/**
 * A provider's capability descriptor describes a model. It must never decide what Atlas may do.
 *
 * Read from the source, not from behaviour: a unit test of the executor would pass while a
 * branch on "this model supports tool calling" sat in the code waiting to loosen a check.
 */
import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..', 'src');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** Every identifier a branch on a model's abilities would have to use. */
const DESCRIPTOR_USE =
  /\b(?:canConverse|capabilitiesFromOllama|refreshCapabilities|ModelCapabilities|UNKNOWN_CAPABILITIES|NOVA_INTELLIGENCE_CAPABILITIES|CLOUD_DECLARED_CAPABILITIES)\b|\bsupports\(\s*[\w.?!]+\s*,\s*['"]|\.toolCalling\b|\.structuredOutput\b|\.capabilities\?\.\(\)/;

/** The only places in the engine allowed to read a descriptor, and why. */
const ALLOWED: Record<string, string> = {
  'engine.ts': 'chooses who writes ordinary conversation; reads `canConverse` and nothing else',
  // Phase D. The gateway reads two features, and only to choose HOW a plan is asked for. Every
  // route ends in the same validation, the same executor and the same confirmation cards, so a
  // capability can change the wording of the request and never what the result may do.
  'gateway/route.ts': 'chooses tools, schema or text from toolCalling / structuredOutput',
  'gateway/plan.ts': 'reads the descriptor once, to pass it to chooseRoute and to step a route down',
  // 2.0.2. The agent loops ask for a reply in one fixed JSON shape; a model the server says can be held to a schema
  // is held to it. Same as the gateway: it changes how the reply is asked for, never what a reply may do.
  'agent/loop.ts': 'asks a structured-output model for the reply as a schema (structuredOutput only)',
  // 2.10. Whether to ask in the native tool-calling form: one function, wording of the request only.
  'agent/native.ts': 'decides whether to attach tools to the ask (toolCalling only), in one function',
};

describe('the capability descriptor grants nothing', () => {
  const files = sources(SRC).map((p) => ({ rel: relative(SRC, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }));

  test('only the conversation router and the gateway read it, and each only for what is listed', () => {
    const users = files.filter((f) => DESCRIPTOR_USE.test(f.text)).map((f) => f.rel);
    expect([...users].sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  test('the gateway uses the descriptor to pick a route and for nothing that gates an action', () => {
    const route = files.find((f) => f.rel === 'gateway/route.ts')!.text;
    expect(route).toMatch(/supports\(caps, 'toolCalling'\)/);
    expect(route).toMatch(/supports\(caps, 'structuredOutput'\)/);
    // Nothing in the gateway consults risk, mode, policy or confirmation.
    for (const f of files.filter((x) => x.rel.startsWith('gateway/'))) {
      expect(f.text, f.rel).not.toMatch(/\bisAvailable\(|riskFor|executionMode|approvedStep|confirm\(/);
    }
  });

  test('the engine reads `canConverse` and no feature that would change what is asked or run', () => {
    const engine = files.find((f) => f.rel === 'engine.ts')!.text;
    expect(engine).toMatch(/canConverse\(/);
    expect(engine).not.toMatch(/supports\(/);
    expect(engine).not.toMatch(/toolCalling|structuredOutput/);
  });

  test('the executor, the registry, risk, policy and every skill are ignorant of it', () => {
    for (const f of files) {
      if (f.rel in ALLOWED) continue;
      expect(f.text, f.rel).not.toMatch(DESCRIPTOR_USE);
    }
  });

  test('the agent loop reads structuredOutput and nothing else about a model', () => {
    const loop = files.find((f) => f.rel === 'agent/loop.ts')!.text;
    expect(loop).toMatch(/structuredOutput/);
    expect(loop).not.toMatch(/toolCalling|canConverse|longContext|supports\(/);
    // and only to attach a response schema to the ask, never in a branch on risk, mode or confirmation
    const uses = loop.split(/\r?\n/).filter((l) => /structuredOutput/.test(l) && !/^\s*(?:\*|\/\/|\/\*)/.test(l));
    expect(uses.length).toBe(1);
  });

  test('no provider module can reach the executor or the registry', () => {
    // The descriptor is built in packages/platform; engine code never imports it, and it never
    // imports the engine. Checked from this side: the engine has no platform provider import.
    for (const f of files) expect(f.text, f.rel).not.toMatch(/from ['"]@atlas\/platform['"]/);
  });

  test('native tool calling reads toolCalling in ONE function, and nothing that gates an action touches the descriptor', () => {
    const native = files.find((f) => f.rel === 'agent/native.ts')!.text;
    const reads = native.split(/\r?\n/).filter((l) => /supports\(|\.toolCalling\b|\.capabilities\?\.\(\)/.test(l) && !/^\s*(?:\*|\/\/|\/\*)/.test(l));
    expect(reads.length).toBe(1);
    // The batching decision and the call conversion never consult a model's abilities.
    for (const name of ['isBatchable', 'readCalls', 'actionOf']) {
      const start = native.indexOf(`function ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      const body = native.slice(start, native.indexOf('\n}', start));
      expect(body, name).not.toMatch(/supports\(|toolCalling|\.capabilities\b|ModelCapabilities/);
    }
  });
});
