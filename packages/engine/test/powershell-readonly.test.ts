/**
 * B1 (approved by Brandon 2026-10-30): Do It + may run VERIFIED read-only PowerShell without the script card.
 * Every other mode still shows the script; anything not provably read-only still asks.
 */
import { describe, expect, test } from 'vitest';
import type { ExecutionMode, Plan, Platform, SkillContext } from '@atlas/core';
import { isVerifiedReadOnly } from '../src/safety/powershell-readonly';
import { createPowerShellSkills } from '../src/skills/powershell-skills';
import { Executor } from '../src/planner/executor';
import { SkillRegistry } from '../src/skills/registry';
import { asksEvenInDoItPlus } from '../src/safety/dangerous';

const ALLOWED = [
  String.raw`Get-ChildItem -Path D:\Dev\Atlas -Recurse`,
  String.raw`Get-Content -LiteralPath 'D:\My Docs\notes.txt' -Tail 5`,
  String.raw`Get-Content -Path src\index.ts`,
  'Get-Location',
  'Get-Date',
  "Get-Date -Format 'yyyy-MM-dd'",
  'Get-ChildItem -Path D:/Dev/Atlas',
  'Get-ChildItem -Path D:/Dev/Atlas -Recurse -File -Depth 2',
  'get-childitem -path src -name',
  'Get-Content -Path README.md -TotalCount 20',
  "Get-Content -LiteralPath 'D:/My Docs/notes.txt' -Tail 5",
  'Get-Item -Path package.json',
  'Test-Path -Path D:/Dev/Atlas/docs',
  'Get-Process -Name node',
];

const REFUSED_OR_ASKED = [
  String.raw`Get-Content -Path D:\Dev\..\Windows\win.ini`,
  String.raw`Get-Content -Path \Windows\win.ini`,
  String.raw`Get-ChildItem -Path HKLM:\Software`,
  // pipelines, chaining, substitution, redirection, dynamic invocation
  'Get-ChildItem | Remove-Item',
  'Get-ChildItem -Path src | Select-Object Name',
  'Get-Date; Remove-Item x',
  'Get-Date && Get-Date',
  String.raw`Get-Content -Path $env:USERPROFILE\secret.txt`,
  'Get-Content -Path "$(whoami).txt"',
  'Get-Content -Path `x`',
  'Get-Date > out.txt',
  'Get-Content -Path a.txt >> b.txt',
  'iex "Get-Date"',
  'Invoke-Expression Get-Date',
  '& Get-Date',
  '. Get-Date',
  'Get-Date\nRemove-Item x',
  '{ Get-Date }',
  '@(Get-Date)',
  // aliases and abbreviations
  'ls',
  'dir D:/Dev',
  'gc README.md',
  'cat README.md',
  'Get-ChildItem -Rec',
  'Get-Content -Path a.txt -Wait',
  'Get-Content -Path:a.txt',
  // not on the list, or mutating
  'Remove-Item -Path x.txt',
  'Set-Content -Path x.txt -Value hi',
  'New-Item -Path x.txt',
  'Out-File -FilePath x.txt',
  'Start-Process notepad',
  'Stop-Process -Name node',
  'Get-Service',
  'Get-ItemProperty -Path HKLM:/Software',
  'Get-Command',
  'echo hi',
  // path tricks
  'Get-Content -Path ../secret.txt',
  String.raw`Get-Content -Path ..\secret.txt`,
  'Get-Content -Path D:/Dev/../Windows/win.ini',
  'Get-ChildItem -Path HKLM:/Software',
  'Get-ChildItem -Path Env:',
  'Get-Content -Path //server/share/x.txt',
  'Get-Content -Path /etc/passwd',
  'Get-ChildItem -Path *',
  'Get-ChildItem -Path ~',
  'Get-Content -Path %USERPROFILE%/x.txt',
  // malformed
  '',
  '   ',
  'Get-Content -Path',
  "Get-Content -Path 'unterminated",
  'Get-Content README.md',
  'Get-ChildItem -Path a -Path b extra',
  "Get-Content -Path 'a''b'",
];

describe('isVerifiedReadOnly', () => {
  for (const s of ALLOWED) test(`accepts: ${s}`, () => expect(isVerifiedReadOnly(s)).toBe(true));
  for (const s of REFUSED_OR_ASKED) test(`does not accept: ${JSON.stringify(s)}`, () => expect(isVerifiedReadOnly(s)).toBe(false));
});

describe('the exemption reaches only Do It +', () => {
  async function runScript(script: string, mode: ExecutionMode) {
    const cards: string[] = [];
    let ran = 0;
    const platform = { runPowerShell: async () => (ran++, { ok: true, stdout: 'x', stderr: '', exitCode: 0, truncated: false }) } as unknown as Platform;
    const registry = new SkillRegistry({ capabilities: () => ['devtools'] });
    registry.registerMany(createPowerShellSkills(platform));
    const ctx: SkillContext = { say: () => {}, showResults: () => {}, confirm: async (q) => (cards.push(q), true) };
    const plan: Plan = { source: 'grammar', intent: 't', confidence: 1, steps: [{ skill: 'powershell.run', args: { script } }] };
    await new Executor(registry).run(plan, ctx, { mode });
    return { cards, ran };
  }

  test('Do It +: a verified read-only script runs with no card', async () => {
    expect(await runScript('Get-ChildItem -Path D:/Dev/Atlas', 'doItPlus')).toEqual({ cards: [], ran: 1 });
  });
  test('Do It +: anything else still asks', async () => {
    for (const s of ['Get-ChildItem | Select-Object Name', 'ls', 'Set-Content -Path a.txt -Value x', 'Get-Date; Get-Date']) {
      const r = await runScript(s, 'doItPlus');
      expect(r.cards, s).toHaveLength(1);
    }
  });
  test('every other mode still shows the same read-only script', async () => {
    for (const mode of ['doIt', 'confirmActions', 'planFirst'] as ExecutionMode[]) {
      const r = await runScript('Get-ChildItem -Path D:/Dev/Atlas', mode);
      expect(r.cards.length, mode).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('approval classification by name', () => {
  test('cancelling a shutdown is not destructive', () => expect(asksEvenInDoItPlus({ id: 'system.shutdownCancel' })).toBe(false));
  test('scheduling one still asks', () => expect(asksEvenInDoItPlus({ id: 'system.shutdownIn' })).toBe(true));
  test('"Skills" is not "kill"', () => expect(asksEvenInDoItPlus({ id: 'engine.searchSkills' })).toBe(false));
  test('destructive names still ask, including ones added later', () => {
    for (const id of ['files.delete', 'x.deleteAll', 'x.removeOld', 'x.wipeDisk', 'storage.emptyAndPurge', 'x.killTask', 'apps.uninstall'])
      expect(asksEvenInDoItPlus({ id }), id).toBe(true);
  });
  test('powershell.run is still on the always-ask list', () => expect(asksEvenInDoItPlus({ id: 'powershell.run' })).toBe(true));
});
