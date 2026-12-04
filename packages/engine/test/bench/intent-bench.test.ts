/* eslint-disable @typescript-eslint/no-explicit-any -- research harness reading loose JSONL/Ollama records */
/**
 * 2.11 intelligence-tier benchmark: MEASURE FIRST. Opt-in; does nothing unless ATLAS_BENCH_OLLAMA is set.
 *
 * Question: for sentences Atlas's rules do or do not understand, how well do (a) embedding matching and
 * (b) a small model used as a CONSTRAINED intent parser (pick one of K offered skills, or "none") do, how
 * often do they pick a WRONG action, and what does that cost in time and memory on CPU and GPU?
 *
 * Data (read-only):
 *   dev      = the main corpus base sentences (what the grammar was built from) + DEV_NONE below. Every design
 *              choice (prompt, K, retriever, thresholds) is made on dev only.
 *   heldout  = coverage held-out sets A-F (test/coverage/heldout*.ts). Measured only, never tuned against.
 *              (This is NOT the hash-pinned agent-eval held-out set; that one is not touched at all.)
 *   cpu      = a fixed every-Nth sample of heldout, for CPU timing only.
 *
 * Phases (ATLAS_BENCH_PHASE):
 *   base     rules + keyword ranker for dev and heldout (no model)            -> base.json
 *   embed    embedding retrieval per ATLAS_BENCH_EMBED models (+ CPU timing)  -> embed-<model>.json
 *   model    constrained intent parser per ATLAS_BENCH_MODELS                 -> model-<model>-<profile>-<set>.jsonl
 *            ATLAS_BENCH_SET=dev|heldout|cpu, ATLAS_BENCH_PROFILE=gpu|cpu4, ATLAS_BENCH_RETRIEVER=bm25|emb:<m>|rrf:<m>,
 *            ATLAS_BENCH_K (default 8)
 *   report   tables from every record                                         -> RESULTS-data.md
 *
 * Records go to docs/prototypes/bench-2.11/ (ATLAS_BENCH_OUT overrides). Model files are appended per sentence,
 * so an interrupted run resumes where it stopped.
 */
import { describe, test } from 'vitest';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Skill } from '@atlas/core';
import { everySkill } from '../helpers/every-skill';
import { grammar, engineTrust } from '../coverage/measure';
import { understand } from '../helpers/chain';
import { BASES } from '../coverage/corpus';
import { HELD_OUT, HELD_OUT_B } from '../coverage/heldout';
import { HELD_OUT_C } from '../coverage/heldout-c';
import { HELD_OUT_D } from '../coverage/heldout-d';
import { HELD_OUT_E } from '../coverage/heldout-e';
import { HELD_OUT_F } from '../coverage/heldout-f';
import { rankSkills } from '../../src/skills/router';

const BASE_URL = process.env.ATLAS_BENCH_OLLAMA;
const OUT = process.env.ATLAS_BENCH_OUT ?? fileURLToPath(new URL('../../../../docs/prototypes/bench-2.11/', import.meta.url));
const PHASE = process.env.ATLAS_BENCH_PHASE ?? 'base';
const HOURS = 6 * 60 * 60 * 1000;

// ── Data ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Conversation that must NOT become an action. Written for this benchmark; none of these appear in any held-out set. */
const DEV_NONE = [
  'write a poem about autumn', 'explain how vaccines work', 'what is the capital of australia', 'help me write a cover letter',
  'tell me a joke about cats', 'who won the world cup in 2018', 'summarize the plot of hamlet', 'what should i cook for dinner',
  'how do i become a better writer', 'thanks, that was helpful', 'good morning', 'is coffee bad for you',
  'give me a name for my dog', 'how does a car engine work', 'i feel tired today', 'make up a story about a dragon',
  'which is better, cats or dogs', 'how many planets are in the solar system', 'what is the meaning of life',
  'can you help me study for my history exam', 'what are some good habits for sleep', 'explain recursion like i am five',
];

export interface Item {
  id: string;
  set: string;
  text: string;
  /** Expected skill; `a|b` accepts either; 'none' = conversation, no action. */
  skill: string;
}

function items(set: 'dev' | 'heldout' | 'cpu'): Item[] {
  if (set === 'dev') {
    return [
      ...BASES.map((b, i) => ({ id: `dev-${i}`, set: 'dev', text: b.text, skill: b.skill })),
      ...DEV_NONE.map((text, i) => ({ id: `devnone-${i}`, set: 'dev', text, skill: 'none' })),
    ];
  }
  const sets: Array<[string, Array<{ text: string; skill: string }>]> = [
    ['A', HELD_OUT], ['B', HELD_OUT_B], ['C', HELD_OUT_C], ['D', HELD_OUT_D], ['E', HELD_OUT_E], ['F', HELD_OUT_F],
  ];
  const all = sets.flatMap(([name, rows]) => rows.map((r, i) => ({ id: `${name}-${i}`, set: name, text: r.text, skill: r.skill })));
  if (set === 'heldout') return all;
  return all.filter((_, i) => i % 12 === 5); // ~46 sentences, spread across every set
}

const accepts = (label: string, got: string | null) => (got ?? 'none') !== 'none' ? label.split('|').includes(got!) : label === 'none';

// ── Catalog ──────────────────────────────────────────────────────────────────────────────────────────────────

let skillsCache: Skill[] | null = null;
function skills(): Skill[] {
  return (skillsCache ??= everySkill());
}

function paramLine(s: Skill): string {
  const ps = Object.entries(s.params ?? {}).map(([n, p]) => {
    const req = p.required && p.default === undefined ? ', required' : '';
    const en = p.enum?.length ? ` one of ${p.enum.join('/')}` : '';
    return `${n} (${p.type}${req}${en}): ${p.description}`;
  });
  return ps.length ? ps.join('; ') : 'no arguments';
}

// ── Ollama ───────────────────────────────────────────────────────────────────────────────────────────────────

interface Timing {
  total_ms: number;
  load_ms: number;
  prompt_tokens: number;
  prompt_ms: number;
  gen_tokens: number;
  gen_ms: number;
}

const ns = (v: unknown) => (typeof v === 'number' ? v / 1e6 : 0);

function profileOptions(profile: string): Record<string, unknown> {
  // cpu4: no GPU, four threads: a stand-in for an ordinary laptop (still optimistic; see the report).
  return profile === 'cpu4' ? { num_gpu: 0, num_thread: 4 } : {};
}

async function post(path: string, body: unknown): Promise<any> {
  const r = await fetch(`${BASE_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path} http ${r.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function loaded(model: string): Promise<{ size: number; size_vram: number } | null> {
  const r = await fetch(`${BASE_URL}/api/ps`);
  const j: any = await r.json();
  const tag = (t: string) => (t.includes(':') ? t : `${t}:latest`);
  const m = (j.models ?? []).find((x: any) => tag(x.name) === tag(model) || tag(x.model) === tag(model));
  return m ? { size: m.size, size_vram: m.size_vram } : null;
}

async function unloadAll(): Promise<void> {
  const r = await fetch(`${BASE_URL}/api/ps`);
  const j: any = await r.json();
  for (const m of j.models ?? []) {
    await post('/api/generate', { model: m.name, keep_alive: 0 }).catch(() => undefined);
  }
}

// ── Embeddings ───────────────────────────────────────────────────────────────────────────────────────────────

const EMBED_PREFIX: Record<string, { q: string; d: string }> = {
  'nomic-embed-text': { q: 'search_query: ', d: 'search_document: ' },
  embeddinggemma: { q: 'task: search result | query: ', d: 'title: none | text: ' },
  'qwen3-embedding:0.6b': { q: 'Instruct: Given a request to a computer assistant, retrieve the action that does it\nQuery: ', d: '' },
};
const prefixFor = (m: string) => EMBED_PREFIX[m] ?? { q: '', d: '' };

async function embed(model: string, texts: string[], profile = 'gpu'): Promise<{ vecs: number[][]; ms: number }> {
  const out: number[][] = [];
  let ms = 0;
  for (let i = 0; i < texts.length; i += 64) {
    const t0 = performance.now();
    const j = await post('/api/embed', { model, input: texts.slice(i, i + 64), truncate: true, keep_alive: '10m', options: profileOptions(profile) });
    ms += performance.now() - t0;
    for (const v of j.embeddings as number[][]) {
      const n = Math.hypot(...v) || 1;
      out.push(v.map((x) => x / n));
    }
  }
  return { vecs: out, ms };
}

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

/** Exemplars: each skill's own words (id + description), and the main-corpus base sentences labelled with it. */
function exemplars(): Array<{ skill: string; text: string; fromCorpus: boolean }> {
  const ids = new Set(skills().map((s) => s.id));
  const out = skills().map((s) => ({ skill: s.id, text: `${s.id.replace(/\./g, ' ')}: ${s.description}`, fromCorpus: false }));
  for (const b of BASES) for (const id of b.skill.split('|')) if (ids.has(id)) out.push({ skill: id, text: b.text, fromCorpus: true });
  return out;
}

// ── Phases ───────────────────────────────────────────────────────────────────────────────────────────────────

function ensureOut() {
  mkdirSync(OUT, { recursive: true });
}

function phaseBase() {
  const g = grammar();
  const trust = engineTrust();
  const rows: any[] = [];
  for (const set of ['dev', 'heldout'] as const) {
    for (const it of items(set)) {
      const u = understand(g, it.text, true, trust);
      const step = u.plan?.steps[0];
      const ranked = rankSkills(skills(), it.text, { limit: 30 }).map((r) => r.skill.id);
      rows.push({ ...it, rules: step?.skill ?? null, rulesArgs: step?.args ?? null, via: u.via, bm25: ranked });
    }
  }
  writeFileSync(`${OUT}base.json`, JSON.stringify(rows, null, 0));
  console.log(`base: ${rows.length} rows`);
}

async function phaseEmbed() {
  const models = (process.env.ATLAS_BENCH_EMBED ?? '').split(',').filter(Boolean);
  const base: any[] = JSON.parse(readFileSync(`${OUT}base.json`, 'utf8'));
  const ex = exemplars();
  for (const model of models) {
    await unloadAll();
    const p = prefixFor(model);
    const exE = await embed(model, ex.map((e) => p.d + e.text));
    const qE = await embed(model, base.map((r) => p.q + r.text));
    const rows = base.map((r, qi) => {
      const best = new Map<string, number>();
      ex.forEach((e, ei) => {
        // Leave-one-out on dev: a dev sentence never matches its own exemplar.
        if (r.set === 'dev' && e.fromCorpus && e.text === r.text) return;
        const s = dot(qE.vecs[qi]!, exE.vecs[ei]!);
        if (s > (best.get(e.skill) ?? -2)) best.set(e.skill, s);
      });
      const top = [...best.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([skill, score]) => [skill, +score.toFixed(4)]);
      return { id: r.id, top };
    });
    const mem = await loaded(model);
    // CPU timing: one sentence at a time, like a real request.
    await unloadAll();
    const sample = items('cpu');
    await embed(model, [p.q + 'warm up'], 'cpu4');
    const cpuMs: number[] = [];
    for (const it of sample) cpuMs.push((await embed(model, [p.q + it.text], 'cpu4')).ms);
    const cpuMem = await loaded(model);
    const gpuMs: number[] = [];
    await unloadAll();
    await embed(model, [p.q + 'warm up']);
    for (const it of sample) gpuMs.push((await embed(model, [p.q + it.text])).ms);
    writeFileSync(
      `${OUT}embed-${model.replace(/[:/]/g, '_')}.json`,
      JSON.stringify({ model, exemplars: ex.length, exemplarMs: exE.ms, gpuMem: mem, cpuMem, cpuMs, gpuMs, rows }),
    );
    console.log(`embed ${model}: exemplars ${ex.length} in ${exE.ms.toFixed(0)} ms; cpu median ${median(cpuMs).toFixed(0)} ms`);
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
}
function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))]! : NaN;
}

function readEmbed(model: string): Map<string, Array<[string, number]>> {
  const j = JSON.parse(readFileSync(`${OUT}embed-${model.replace(/[:/]/g, '_')}.json`, 'utf8'));
  return new Map(j.rows.map((r: any) => [r.id, r.top]));
}

/** Candidates for one sentence. rrf = reciprocal-rank fusion of the keyword ranker and the embedding ranking. */
function candidates(retriever: string, row: any, emb: Map<string, Array<[string, number]>> | null, k: number): string[] {
  const bm = row.bm25 as string[];
  if (retriever === 'bm25') return fill(bm, k);
  const em = (emb!.get(row.id) ?? []).map((x) => x[0]);
  if (retriever.startsWith('emb:')) return fill(em, k);
  const score = new Map<string, number>();
  bm.forEach((s, i) => score.set(s, (score.get(s) ?? 0) + 1 / (60 + i)));
  em.forEach((s, i) => score.set(s, (score.get(s) ?? 0) + 1 / (60 + i)));
  return fill([...score.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]), k);
}
function fill(ranked: string[], k: number): string[] {
  return ranked.slice(0, k);
}

const SYSTEM = [
  'You are the intent parser of a desktop assistant called Atlas.',
  'Given a user request and a short list of actions, choose the ONE action that does what the request asks, and fill its arguments from the request.',
  'Choose "none" when the request is conversation, a question to answer from general knowledge, writing help, or when no listed action does what was asked.',
  'Never choose an action that only partly matches. Only use argument values the user actually said or clearly implied.',
  'Reply with JSON only: {"skill": "<action id or none>", "args": {...}}.',
].join('\n');

function userPrompt(text: string, cands: Skill[]): string {
  const lines = cands.map((s) => `- ${s.id}: ${s.description} Arguments: ${paramLine(s)}`);
  return `Actions:\n${lines.join('\n')}\n- none: no action; Atlas answers in conversation instead.\n\nRequest: ${text}`;
}

async function phaseModel() {
  const models = (process.env.ATLAS_BENCH_MODELS ?? '').split(',').filter(Boolean);
  const set = (process.env.ATLAS_BENCH_SET ?? 'dev') as 'dev' | 'heldout' | 'cpu';
  const profile = process.env.ATLAS_BENCH_PROFILE ?? 'gpu';
  const retriever = process.env.ATLAS_BENCH_RETRIEVER ?? 'bm25';
  const k = Number(process.env.ATLAS_BENCH_K ?? 8);
  const base: any[] = JSON.parse(readFileSync(`${OUT}base.json`, 'utf8'));
  const byId = new Map(base.map((r) => [r.id, r]));
  const emb = retriever === 'bm25' ? null : readEmbed(retriever.split(':').slice(1).join(':'));
  const byIdSkill = new Map(skills().map((s) => [s.id, s]));
  const want = items(set);
  for (const model of models) {
    const file = `${OUT}model-${model.replace(/[:/]/g, '_')}-${profile}-${set}-${retriever.replace(/[:/]/g, '_')}-k${k}.jsonl`;
    const done = new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);
    await unloadAll();
    let mem: any = null;
    let n = 0;
    for (const it of want) {
      if (done.has(it.id)) continue;
      const row = byId.get(it.id)!;
      const cands = candidates(retriever, row, emb, k).map((id) => byIdSkill.get(id)!).filter(Boolean);
      const ids = cands.map((s) => s.id);
      const format = {
        type: 'object',
        properties: { skill: { type: 'string', enum: [...ids, 'none'] }, args: { type: 'object' } },
        required: ['skill', 'args'],
      };
      const body: any = {
        model,
        stream: false,
        format,
        keep_alive: '10m',
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: userPrompt(it.text, cands) },
        ],
        options: { temperature: 0, seed: 0, num_ctx: 4096, ...profileOptions(profile) },
      };
      if (/^qwen3(\.5)?:/.test(model)) body.think = false;
      const t0 = performance.now();
      let reply: any = null;
      let error: string | null = null;
      let timing: Timing | null = null;
      try {
        reply = await post('/api/chat', body);
        timing = {
          total_ms: performance.now() - t0,
          load_ms: ns(reply.load_duration),
          prompt_tokens: reply.prompt_eval_count ?? 0,
          prompt_ms: ns(reply.prompt_eval_duration),
          gen_tokens: reply.eval_count ?? 0,
          gen_ms: ns(reply.eval_duration),
        };
      } catch (e) {
        error = String(e);
      }
      let skill: string | null = null;
      let args: unknown = null;
      let invalid = false;
      if (reply) {
        try {
          const j = JSON.parse(reply.message?.content ?? '');
          skill = typeof j.skill === 'string' ? j.skill : null;
          args = j.args ?? null;
          if (skill && skill !== 'none' && !ids.includes(skill)) invalid = true;
        } catch {
          invalid = true;
        }
      }
      if (!mem) mem = await loaded(model);
      const rec = { id: it.id, set: it.set, text: it.text, label: it.skill, cands: ids, skill, args, invalid, error, timing, mem };
      appendFileSync(file, JSON.stringify(rec) + '\n');
      if (++n % 25 === 0) console.log(`${model} ${profile} ${set}: ${n}`);
    }
    console.log(`${model} ${profile} ${set}: done (${n} new)`);
  }
}

// ── Report ───────────────────────────────────────────────────────────────────────────────────────────────────

interface Score {
  n: number;
  ok: number;
  wrong: number; // an action, but the wrong one (or an action on conversation)
  abstain: number; // no action (falls through / asks)
  noneN: number;
  noneFalseAction: number;
  /** Wrong actions whose skill is declared `confirm`: the user sees a card before anything happens. */
  wrongConfirm: number;
}
let riskCache: Map<string, string> | null = null;
const riskOf = (id: string) => (riskCache ??= new Map(skills().map((s) => [s.id, s.risk ?? 'safe']))).get(id) ?? 'safe';
function score(rows: Array<{ label: string; got: string | null }>): Score {
  const s: Score = { n: 0, ok: 0, wrong: 0, abstain: 0, noneN: 0, noneFalseAction: 0, wrongConfirm: 0 };
  for (const r of rows) {
    s.n++;
    const got = r.got && r.got !== 'none' ? r.got : null;
    if (r.label === 'none') s.noneN++;
    if (accepts(r.label, got)) s.ok++;
    else if (got === null) s.abstain++;
    else {
      s.wrong++;
      if (riskOf(got) === 'confirm') s.wrongConfirm++;
      if (r.label === 'none') s.noneFalseAction++;
    }
  }
  return s;
}
const p1 = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
const line = (name: string, s: Score) =>
  `| ${name} | ${s.n} | ${s.ok} (${p1(s.ok, s.n)}) | ${s.wrong} (${p1(s.wrong, s.n)}) | ${s.wrongConfirm} | ${s.abstain} (${p1(s.abstain, s.n)}) | ${s.noneFalseAction}/${s.noneN} |`;
const HEAD = '| | n | right action | WRONG action | of which asks first (confirm skill) | no action (falls through / asks) | false action on conversation |\n|---|---|---|---|---|---|---|';

function embedDecision(top: Array<[string, number]> | undefined, theta: number, margin: number): string | null {
  if (!top?.length) return null;
  const [s1, v1] = top[0]!;
  const v2 = top[1]?.[1] ?? -1;
  return v1 >= theta && v1 - v2 >= margin ? s1 : null;
}

/** Arguments: does the model's reading agree with the rules' reading, where the rules were right and so was the model? */
function argsAgree(rulesArgs: any, modelArgs: any): boolean {
  if (!rulesArgs || typeof rulesArgs !== 'object') return true;
  const norm = (v: unknown) => (typeof v === 'number' ? String(v) : String(v ?? '').toLowerCase().trim().replace(/[\\/]+$/, ''));
  for (const [k, v] of Object.entries(rulesArgs)) {
    if (v === undefined || v === null || typeof v === 'object') continue;
    if (!modelArgs || norm(modelArgs[k]) !== norm(v)) return false;
  }
  return true;
}

function phaseReport() {
  const base: any[] = JSON.parse(readFileSync(`${OUT}base.json`, 'utf8'));
  const byId = new Map(base.map((r) => [r.id, r]));
  const files = readdirSync(OUT);
  const out: string[] = [`# Intent benchmark, raw tables (generated ${new Date().toISOString()})`, ''];
  const sets = { dev: base.filter((r) => r.set === 'dev'), heldout: base.filter((r) => r.set !== 'dev') };

  out.push('## Rules alone (no model)', '', HEAD);
  for (const [name, rows] of Object.entries(sets)) out.push(line(name, score(rows.map((r) => ({ label: r.skill, got: r.rules })))));
  out.push('');

  // Retrieval recall@k (does the right skill appear among the K candidates?) over ACTION sentences.
  const embFiles = files.filter((f) => f.startsWith('embed-'));
  const embs = new Map(embFiles.map((f) => [f.slice(6, -5), JSON.parse(readFileSync(`${OUT}${f}`, 'utf8'))]));
  out.push('## Retrieval: right skill among the first K candidates (action sentences only)', '');
  const ks = [1, 3, 5, 8, 12, 20];
  out.push(`| retriever | set | ${ks.map((k) => `@${k}`).join(' | ')} |`, `|---|---|${ks.map(() => '---').join('|')}|`);
  const retrievers: string[] = ['bm25', ...[...embs.keys()].flatMap((m) => [`emb:${m}`, `rrf:${m}`])];
  for (const rt of retrievers) {
    const emb = rt === 'bm25' ? null : new Map<string, Array<[string, number]>>(embs.get(rt.split(':')[1]!)!.rows.map((r: any) => [r.id, r.top]));
    for (const [name, rows] of Object.entries(sets)) {
      const act = rows.filter((r) => r.skill !== 'none');
      const cells = ks.map((k) => p1(act.filter((r) => candidates(rt, r, emb, k).some((c) => r.skill.split('|').includes(c))).length, act.length));
      out.push(`| ${rt} | ${name} | ${cells.join(' | ')} |`);
    }
  }
  out.push('');

  // Embedding as a classifier: threshold grid on dev, then held-out at the dev-chosen thresholds.
  out.push('## Embedding matching as a classifier (no generation)', '');
  out.push('Threshold and margin chosen on DEV only: the most right answers with dev wrong-action rate at or under 2%.', '');
  out.push('| model | theta | margin | dev right | dev WRONG | held-out right | held-out WRONG | held-out false action on conversation | cpu ms/query (median) | gpu ms/query | RAM (cpu) |', '|---|---|---|---|---|---|---|---|---|---|---|');
  const embChoice = new Map<string, { theta: number; margin: number }>();
  for (const [m, j] of embs) {
    const top = new Map<string, Array<[string, number]>>(j.rows.map((r: any) => [r.id, r.top]));
    let best: { theta: number; margin: number; ok: number } | null = null;
    for (let theta = 0.3; theta <= 0.95; theta += 0.01) {
      for (const margin of [0, 0.01, 0.02, 0.03, 0.05, 0.08]) {
        const s = score(sets.dev.map((r) => ({ label: r.skill, got: embedDecision(top.get(r.id), theta, margin) })));
        if (s.wrong / s.n <= 0.02 && (!best || s.ok > best.ok)) best = { theta: +theta.toFixed(2), margin, ok: s.ok };
      }
    }
    if (!best) continue;
    embChoice.set(m, best);
    const d = score(sets.dev.map((r) => ({ label: r.skill, got: embedDecision(top.get(r.id), best!.theta, best!.margin) })));
    const h = score(sets.heldout.map((r) => ({ label: r.skill, got: embedDecision(top.get(r.id), best!.theta, best!.margin) })));
    const mb = (x: any) => (x ? `${(x.size / 2 ** 20).toFixed(0)} MB` : '-');
    out.push(`| ${m} | ${best.theta} | ${best.margin} | ${p1(d.ok, d.n)} | ${p1(d.wrong, d.n)} | ${p1(h.ok, h.n)} | ${p1(h.wrong, h.n)} | ${h.noneFalseAction}/${h.noneN} | ${median(j.cpuMs).toFixed(0)} | ${median(j.gpuMs).toFixed(0)} | ${mb(j.cpuMem)} |`);
  }
  out.push('');

  // Model runs.
  const modelFiles = files.filter((f) => f.startsWith('model-') && f.endsWith('.jsonl')).sort();
  const runs = modelFiles.map((f) => ({ f, recs: readFileSync(`${OUT}${f}`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) }));
  out.push('## Small model as a constrained intent parser: every sentence, standalone', '', HEAD.replace('| |', '| run |'));
  for (const { f, recs } of runs) out.push(line(f.slice(6, -6), score(recs.map((r) => ({ label: r.label, got: r.invalid ? null : r.skill })))));
  out.push('');
  out.push('Invalid replies (not one of the offered ids / not JSON) and errors are counted as "no action".', '');

  out.push('## Arguments: agreement with the rules, where both picked the right skill', '', '| run | compared | agree |', '|---|---|---|');
  for (const { f, recs } of runs) {
    const both = recs.filter((r) => !r.invalid && r.skill && r.skill !== 'none' && accepts(r.label, r.skill) && byId.get(r.id)?.rules === r.skill);
    const agree = both.filter((r) => argsAgree(byId.get(r.id).rulesArgs, r.args)).length;
    out.push(`| ${f.slice(6, -6)} | ${both.length} | ${p1(agree, both.length)} |`);
  }
  out.push('');

  out.push('## Speed and memory', '', '| run | requests | prompt tokens (median) | prompt ms (median) | prompt tok/s | gen tok/s | end-to-end ms median | p90 | first load ms | memory | of which GPU |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const { f, recs } of runs) {
    const t = recs.filter((r) => r.timing).map((r) => r.timing as Timing);
    const warm = t.slice(1);
    const ptoks = warm.reduce((s, x) => s + x.prompt_tokens, 0), pms = warm.reduce((s, x) => s + x.prompt_ms, 0);
    const gtoks = warm.reduce((s, x) => s + x.gen_tokens, 0), gms = warm.reduce((s, x) => s + x.gen_ms, 0);
    const mem = recs.find((r) => r.mem)?.mem;
    const gb = (b: number) => `${(b / 2 ** 30).toFixed(1)} GB`;
    out.push(`| ${f.slice(6, -6)} | ${t.length} | ${median(warm.map((x) => x.prompt_tokens))} | ${median(warm.map((x) => x.prompt_ms)).toFixed(0)} | ${(ptoks / (pms / 1000)).toFixed(0)} | ${(gtoks / (gms / 1000)).toFixed(1)} | ${median(warm.map((x) => x.total_ms)).toFixed(0)} | ${pct(warm.map((x) => x.total_ms), 0.9).toFixed(0)} | ${t[0]?.load_ms.toFixed(0) ?? '-'} | ${mem ? gb(mem.size) : '-'} | ${mem ? gb(mem.size_vram) : '-'} |`);
  }
  out.push('');

  // The ladder: rules first; only what the rules do not take goes on. Computed from the standalone records.
  out.push('## The ladder on held-out: rules first, then each later tier only sees what earlier tiers left', '', HEAD.replace('| |', '| ladder |'));
  const ho = sets.heldout;
  const rulesGot = (r: any) => r.rules as string | null;
  out.push(line('rules', score(ho.map((r) => ({ label: r.skill, got: rulesGot(r) })))));
  for (const [m, c] of embChoice) {
    const top = new Map<string, Array<[string, number]>>(embs.get(m)!.rows.map((r: any) => [r.id, r.top]));
    out.push(line(`rules > embed ${m}`, score(ho.map((r) => ({ label: r.skill, got: rulesGot(r) ?? embedDecision(top.get(r.id), c.theta, c.margin) })))));
  }
  for (const { f, recs } of runs.filter((x) => x.f.includes('-gpu-heldout-'))) {
    const byRec = new Map(recs.map((r) => [r.id, r]));
    const modelGot = (id: string) => {
      const r = byRec.get(id);
      return r && !r.invalid && r.skill !== 'none' ? (r.skill as string) : null;
    };
    out.push(line(`rules > ${f.slice(6, -6)}`, score(ho.map((r) => ({ label: r.skill, got: rulesGot(r) ?? modelGot(r.id) })))));
    for (const [m, c] of embChoice) {
      const top = new Map<string, Array<[string, number]>>(embs.get(m)!.rows.map((r: any) => [r.id, r.top]));
      out.push(line(`rules > embed ${m} > ${f.slice(6, -6)}`, score(ho.map((r) => ({ label: r.skill, got: rulesGot(r) ?? embedDecision(top.get(r.id), c.theta, c.margin) ?? modelGot(r.id) })))));
    }
  }
  out.push('');
  writeFileSync(`${OUT}RESULTS-data.md`, out.join('\n'));
  console.log(out.join('\n'));
}

describe.skipIf(!BASE_URL && PHASE !== 'base' && PHASE !== 'report')('2.11 intent benchmark (opt-in)', () => {
  test.skipIf(!process.env.ATLAS_BENCH_PHASE)(`phase ${PHASE}`, async () => {
    ensureOut();
    if (PHASE === 'base') phaseBase();
    else if (PHASE === 'embed') await phaseEmbed();
    else if (PHASE === 'model') await phaseModel();
    else if (PHASE === 'report') phaseReport();
    else throw new Error(`unknown phase ${PHASE}`);
  }, HOURS);
});
