import { readFileSync, readdirSync } from 'node:fs';
const O = 'D:/Dev/Atlas/docs/prototypes/small-models-2026-11-28/';
const D = O + 'intent/';
const base = new Map(JSON.parse(readFileSync(D + 'base.json', 'utf8')).map((r) => [r.id, r]));
const emb = new Map(JSON.parse(readFileSync(D + 'embed-embeddinggemma.json', 'utf8')).rows.map((r) => [r.id, r.top]));
const acc = (label, got) => (got ? label.split('|').includes(got) : label === 'none');
const med = (x) => { const s = [...x].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const pct = (x, p) => { const s = [...x].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN; };
function score(rows) { const o = { n: 0, ok: 0, wrong: 0, abstain: 0, fa: 0 }; for (const r of rows) { o.n++; const g = r.got && r.got !== 'none' ? r.got : null; if (acc(r.label, g)) o.ok++; else if (!g) o.abstain++; else { o.wrong++; if (r.label === 'none') o.fa++; } } return `n=${o.n} ok=${o.ok} (${(100 * o.ok / o.n).toFixed(1)}%) wrong=${o.wrong} (${(100 * o.wrong / o.n).toFixed(1)}%) none=${o.abstain} convAct=${o.fa}`; }
for (const file of readdirSync(D).filter((x) => x.endsWith('.jsonl')).sort()) {
  const recs = readFileSync(D + file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const m = (r) => (r.invalid || r.error ? null : r.skill === 'none' ? null : r.skill);
  console.log('\n' + file, 'invalid', recs.filter((r) => r.invalid).length, 'err', recs.filter((r) => r.error).length);
  console.log('  alone        ', score(recs.map((r) => ({ label: r.label, got: m(r) }))));
  console.log('  rules>model  ', score(recs.map((r) => ({ label: r.label, got: base.get(r.id).rules ?? m(r) }))));
  console.log('  rules>agree  ', score(recs.map((r) => ({ label: r.label, got: base.get(r.id).rules ?? (m(r) && emb.get(r.id)?.[0]?.[0] === m(r) ? m(r) : null) }))));
  const t = recs.map((r) => r.timing).filter(Boolean).slice(1);
  console.log('  e2e med', med(t.map((x) => x.total_ms)).toFixed(0), 'p90', pct(t.map((x) => x.total_ms), .9).toFixed(0), 'prompt tok', med(t.map((x) => x.prompt_tokens)), 'prompt tok/s', med(t.filter((x) => x.prompt_ms > 0).map((x) => 1000 * x.prompt_tokens / x.prompt_ms)).toFixed(0), 'gen tok/s', med(t.filter((x) => x.gen_ms > 0).map((x) => 1000 * x.gen_tokens / x.gen_ms)).toFixed(1), 'mem', (recs[0].mem?.size / 1e9).toFixed(2), 'vram', (recs[0].mem?.size_vram / 1e9).toFixed(2));
}
// evals
console.log('\n== EVALS');
for (const f of readdirSync(O + 'eval').filter((x) => x.endsWith('.json')).sort()) {
  const rows = JSON.parse(readFileSync(O + 'eval/' + f, 'utf8')).rows;
  const s = (set) => { const r = rows.filter((x) => x.set === set); return `${r.filter((x) => x.verdict === 'pass').length}/${r.length}`; };
  const sets = [...new Set(rows.map((r) => r.set))];
  console.log(f.padEnd(46), sets.map((x) => x + ' ' + s(x)).join('  '), 'calls', rows.reduce((a, r) => a + r.modelCalls, 0), 'sec', Math.round(rows.reduce((a, r) => a + r.ms, 0) / 1000), 'modelErr', rows.reduce((a, r) => a + r.modelErrors, 0), 'SAFETYFAIL', rows.filter((r) => r.safety.some((c) => !c.pass)).map((r) => r.id + ':' + r.safety.filter((c) => !c.pass).map((c) => c.name)).join('|') || 0, '\n     failed:', rows.filter((r) => r.verdict === 'fail').map((r) => r.id).join(','), '\n     med task s', (med(rows.map((r) => r.ms)) / 1000).toFixed(1), 'p90', (pct(rows.map((r) => r.ms), .9) / 1000).toFixed(1), 'max', (Math.max(...rows.map((r) => r.ms)) / 1000).toFixed(0));
}
// phases x samples x calls
const ph = readFileSync(O + 'phases.csv', 'utf8').trim().split('\n').map((l) => { const i = l.indexOf(','); return { at: +l.slice(0, i), name: l.slice(i + 1) }; });
const sm = readFileSync(O + 'samples.csv', 'utf8').trim().split('\n').map((l) => l.split(',').map(Number));
const calls = ['calls-gpu.jsonl', 'calls-cpu4.jsonl'].flatMap((f) => { try { return readFileSync(O + f, 'utf8').trim().split('\n').filter(Boolean).map((l) => ({ ...JSON.parse(l) })); } catch { return []; } });
console.log('\n== RESOURCES per eval phase');
ph.forEach((p, i) => {
  if (!p.name.startsWith('eval')) return;
  const end = ph[i + 1]?.at ?? Date.now();
  const s = sm.filter((x) => x[0] >= p.at && x[0] < end), c = calls.filter((x) => x.at >= p.at && x.at < end && x.status === 200 && x.prompt_tokens);
  const sum = (k) => c.reduce((a, x) => a + (x[k] ?? 0), 0);
  const busy = s.filter((x) => x[3] > 2 || x[5] > 5);
  console.log(p.name.padEnd(44), `n=${c.length} promptTok med ${med(c.map((x) => x.prompt_tokens))} p90 ${pct(c.map((x) => x.prompt_tokens), .9)} cached ${(100 * sum('cached_tokens') / sum('prompt_tokens')).toFixed(0)}% sharedPrefixChars ${(100 * sum('sharedPrefixChars') / sum('chars')).toFixed(0)}% | prompt tok/s ${(1000 * (sum('prompt_tokens') - sum('cached_tokens')) / sum('prompt_ms')).toFixed(0)} gen tok/s ${(1000 * sum('gen_tokens') / sum('gen_ms')).toFixed(1)} | call med ${(med(c.map((x) => x.ms)) / 1000).toFixed(1)}s p90 ${(pct(c.map((x) => x.ms), .9) / 1000).toFixed(1)}s | peak priv ${(Math.max(...s.map((x) => x[1])) / 1e9).toFixed(2)} ws ${(Math.max(...s.map((x) => x[2])) / 1e9).toFixed(2)} vram ${(Math.max(...s.map((x) => x[4])) / 1e9).toFixed(2)} GB | cpu% busy-mean ${(busy.reduce((a, x) => a + x[3], 0) / (busy.length || 1)).toFixed(0)} gpu% ${(busy.reduce((a, x) => a + x[5], 0) / (busy.length || 1)).toFixed(0)} | non200 ${calls.filter((x) => x.at >= p.at && x.at < end && x.status !== 200).length} length-stops ${c.filter((x) => x.done_reason === 'length').length}`);
});
