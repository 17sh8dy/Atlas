/** `security.defenderScan`: a Microsoft Defender scan with Windows' own scanner. Atlas never deletes or quarantines. */

import { assert, test } from 'vitest';
import type { DefenderScan, Platform } from '@atlas/core';
import { Grammar } from '../src/planner/grammar';
import { createCoreGrammar } from '../src/planner/core-grammar';
import { createExtraGrammar } from '../src/planner/extra-grammar';
import { WorkingMemory } from '../src/working-memory';
import { createCatalogSystemSkills, describeDefenderScan } from '../src/skills/catalog-system-skills';
import { asksEvenInDoItPlus } from '../src/safety/dangerous';

function grammar(): Grammar {
  const g = new Grammar();
  g.addMany(createCoreGrammar(new WorkingMemory()));
  g.addMany(createExtraGrammar());
  return g;
}
const plan = (text: string) =>
  grammar()
    .parse(text)
    ?.steps.map((s) => [s.skill, s.args]);

test('asking for a virus scan of the PC is a quick scan', () => {
  for (const text of [
    'scan my pc for viruses',
    'check my computer for malware',
    'run a defender scan',
    'run a quick virus scan',
    'do a windows defender scan on my laptop',
    'do a virus scan',
    'can you check for viruses?',
    'virus scan',
  ]) {
    assert.deepEqual(plan(text), [['security.defenderScan', {}]], text);
  }
});

test('a scan of one place keeps the place', () => {
  assert.deepEqual(plan('scan my downloads for viruses'), [['security.defenderScan', { path: 'my downloads' }]]);
  assert.deepEqual(plan('scan D:\\Games\\mods for malware'), [['security.defenderScan', { path: 'D:\\Games\\mods' }]]);
  assert.deepEqual(plan('run a virus scan on D:\\Downloads\\setup.exe'), [['security.defenderScan', { path: 'D:\\Downloads\\setup.exe' }]]);
});

test('asking whether Defender is on still only reads', () => {
  assert.deepEqual(plan('is defender running'), [['security.status', {}]]);
});

test('it always asks first, even in Do It +, and the card says what will happen', () => {
  const skill = createCatalogSystemSkills({} as Platform).find((s) => s.id === 'security.defenderScan')!;
  assert.equal(skill.risk, 'confirm');
  assert.isTrue(asksEvenInDoItPlus(skill));
  assert.match(skill.confirmAs!({}), /quick scan.*Atlas deletes nothing/);
  assert.match(skill.confirmAs!({ path: 'D:\\x' }), /D:\\x \(report only: nothing is moved or removed\)/);
});

test('a known folder word becomes its real path; no path means a quick scan', async () => {
  const calls: (string | undefined)[] = [];
  const result: DefenderScan = { scope: 'quick', reportOnly: false, timedOut: false, threats: [], summary: 'Scanning found no threats.' };
  const platform = {
    defenderScan: async (p?: string) => (calls.push(p), result),
    knownFolder: async (id: string) => `C:\\Users\\me\\${id[0]!.toUpperCase()}${id.slice(1)}`,
  } as unknown as Platform;
  const skill = createCatalogSystemSkills(platform).find((s) => s.id === 'security.defenderScan')!;
  const quick = await skill.run({}, {} as never);
  assert.isTrue(quick.ok);
  await skill.run({ path: 'my downloads' }, {} as never);
  await skill.run({ path: 'D:\\x' }, {} as never);
  assert.deepEqual(calls, [undefined, 'C:\\Users\\me\\Downloads', 'D:\\x']);
});

test('the reply says only what Defender reported, and what happened to it', () => {
  assert.equal(
    describeDefenderScan({ scope: 'quick', reportOnly: false, timedOut: false, threats: [], summary: null }),
    '🛡️ Defender quick scan finished: no threats found.',
  );
  const found = describeDefenderScan({
    scope: 'D:\\x',
    reportOnly: true,
    timedOut: false,
    threats: [{ name: 'Virus:DOS/EICAR_Test_File', files: ['D:\\x\\eicar.com'] }],
    summary: null,
  });
  assert.include(found, 'found 1 threat:');
  assert.include(found, '• Virus:DOS/EICAR_Test_File (D:\\x\\eicar.com)');
  assert.include(found, 'Nothing was changed');
  const quick = describeDefenderScan({ scope: 'quick', reportOnly: false, timedOut: false, threats: [{ name: 'A', files: [] }, { name: 'B', files: [] }], summary: null });
  assert.include(quick, 'found 2 threats');
  assert.include(quick, "Atlas didn't delete anything");
  assert.include(describeDefenderScan({ scope: 'quick', reportOnly: false, timedOut: true, threats: [], summary: null }), 'may not have finished');
});

test('a failure is reported, never turned into "no threats"', async () => {
  const platform = { defenderScan: async () => { throw new Error("Defender couldn't run the scan (hr = 0x800106BA)."); } } as unknown as Platform;
  const skill = createCatalogSystemSkills(platform).find((s) => s.id === 'security.defenderScan')!;
  const r = await skill.run({}, {} as never);
  assert.isFalse(r.ok);
});
