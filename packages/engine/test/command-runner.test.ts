/**
 * Commands without a model (2.15): what is recognised as a command line, when each execution mode asks,
 * what Full access lifts, and how failures are reported.
 */

import { describe, expect, it, vi } from 'vitest';
import type { ExecutionMode, Platform, SkillContext, ToolResult } from '@atlas/core';
import { createCoreGrammar } from '../src/planner/core-grammar';
import { createExtraGrammar } from '../src/planner/extra-grammar';
import { Grammar } from '../src/planner/grammar';
import { WorkingMemory } from '../src/working-memory';
import { SkillRegistry } from '../src/skills/registry';
import { createFullAccessSkill } from '../src/skills/full-access-skill';
import { commandRefusal, createPowerShellSkills } from '../src/skills/powershell-skills';
import { isHarmlessCommand, needsAdministrator, windowsRefused } from '../src/safety/command-checks';
import { Engine } from '../src/engine';

const grammar = new Grammar();
grammar.addMany(createCoreGrammar(new WorkingMemory()));
grammar.addMany(createExtraGrammar());
const steps = (text: string) => grammar.parse(text)?.steps.map((s) => ({ skill: s.skill, args: s.args })) ?? [];
const command = (text: string) => steps(text)[0];

describe('recognising a command with no model', () => {
  it.each([
    ['ipconfig /all', 'ipconfig /all', 'cmd'],
    ['run ipconfig /all', 'ipconfig /all', 'cmd'],
    ['run npm test', 'npm test', 'cmd'],
    ['npm run build --if-present', 'npm run build --if-present', 'cmd'],
    ['git log --oneline', 'git log --oneline', 'cmd'],
    ['run git status', 'git status', 'cmd'],
    ['cargo build', 'cargo build', 'cmd'],
    ['cmake --build build', 'cmake --build build', 'cmd'],
    ['node -v', 'node -v', 'cmd'],
    ['where git', 'where git', 'cmd'],
    ['run whoami', 'whoami', 'cmd'],
    ['run command dir', 'dir', 'cmd'],
    ['run mytool --verbose', 'mytool --verbose', 'cmd'],
    ['cmd: dir /b', 'dir /b', 'cmd'],
    ['run Get-Date', 'Get-Date', 'powershell'],
  ])('%s', (said, script, shell) => {
    const { project, ...args } = command(said)!.args;
    expect({ skill: command(said)!.skill, args }).toEqual({ skill: 'powershell.run', args: { script, shell } });
    // Project tools start in the current project when there is one.
    expect(project).toBe(/^(?:git|npm|cargo|cmake) /.test(script) ? 'prefer' : undefined);
  });

  it('runs a script file from its own folder', () => {
    expect(command('run D:\\Dev\\my tools\\build.bat')).toEqual({
      skill: 'powershell.run',
      args: { script: '.\\build.bat', shell: 'cmd', cwd: 'D:\\Dev\\my tools' },
    });
    expect(command('run the script D:\\Dev\\a.ps1')?.args).toMatchObject({ script: '.\\a.ps1', shell: 'powershell', cwd: 'D:\\Dev' });
    expect(command('run D:\\x.py')?.args).toMatchObject({ script: 'python .\\x.py', cwd: 'D:\\' });
  });

  it('splits "then" into two commands, run in order', () => {
    expect(steps('run git status then npm test').map((s) => s.args.script)).toEqual(['git status', 'npm test']);
  });

  it('asks for administrator only when the words do', () => {
    expect(command('run as admin: sfc /scannow')?.skill).toBe('shell.full');
    expect(command('run cmd as admin: dir')?.skill).toBe('shell.full');
  });

  it.each(['open notepad', 'run notepad', 'run steam', 'make a folder called x', 'where is my file', 'run the tests', 'ping google.com', 'git status', 'npm install', 'run python game.py'])(
    'leaves "%s" to the skill that already meant it',
    (said) => {
      expect(command(said)?.skill).not.toBe('powershell.run');
    },
  );
});

describe('plain English, with no model', () => {
  it.each([
    ["what's using port 3000", 'Get-NetTCPConnection -LocalPort 3000 '],
    ['kill whatever is on port 3000', 'Stop-Process'],
    ['free up port 5173', 'Stop-Process'],
    ['show open ports', 'Get-NetTCPConnection -State Listen'],
    ["what's my mac address", 'getmac /v'],
    ["what's my public ip", 'nslookup myip.opendns.com'],
    ['scan system files', 'sfc /scannow'],
    ['check for disk errors', 'chkdsk C: /scan'],
    ['check drive d for errors', 'chkdsk D: /scan'],
    ['show the last 5 commits', 'git log --oneline -5'],
    ['who changed src\\app.ts', 'git log --format='],
    ['undo my last commit', 'git reset --soft HEAD~1'],
    ['clone https://github.com/a/b', 'git clone https://github.com/a/b'],
    ['create a python virtual environment', 'python -m venv .venv'],
    ['compile main.cpp', 'g++ main.cpp -o main.exe'],
    ['build with cmake', 'cmake --build build'],
    ['install lodash with npm', 'npm install lodash'],
    ['install requests with pip', 'pip install requests'],
    ['search winget for vlc', 'winget search vlc'],
    ['stop all docker containers', 'docker stop'],
    ['check if google.com is reachable', 'ping -n 4 google.com'],
    ['test port 443 on example.com', 'Test-NetConnection -ComputerName example.com -Port 443'],
    ['check node version', 'node --version'],
    ["what's in my PATH", 'path'],
    ['can you show my gpu please', 'Win32_VideoController'],
  ])('%s', (said, part) => {
    const step = command(said) ?? command(said.replace(/^can you /, ''));
    expect(step?.skill).toBe('powershell.run');
    expect(String(step?.args.script)).toContain(part);
  });

  it.each([
    'clone https://github.com/a/b & del x',
    'install lodash & del x with npm',
    'install -g with npm',
    'search winget for vlc | del x',
    'check if google.com;calc is reachable',
    'compile a.cpp && del x',
    'what is using port 99999',
  ])('takes no extra command from "%s"', (said) => {
    for (const s of steps(said)) expect(String(s.args.script ?? '')).not.toMatch(/del x|calc|99999|-g$/);
  });

  it.each(['what is my public ip address', 'is google.com reachable', 'install python', 'uninstall zoom', 'show my ip address', 'kill chrome', 'how much ram do i have', 'stash my changes'])(
    'leaves "%s" to its own skill',
    (said) => expect(command(said)?.skill).not.toBe('powershell.run'),
  );

  it('runs a plain question without a card, but not a change', async () => {
    const s = setup();
    for (const said of ["what's using port 3000", 'show open ports', 'show the last 5 commits', 'show firewall status', "what's in my PATH"]) {
      const args = command(said)!.args;
      expect(isHarmlessCommand(args.shell as 'cmd', String(args.script)), said).toBe(true);
    }
    expect(await s.kind(String(command('undo my last commit')!.args.script))).toBe('ask');
    expect(needsAdministrator(String(command('turn off hibernation')!.args.script))).toBe(true);
    expect(needsAdministrator(String(command('check for disk errors')!.args.script))).toBe(true);
  });

  it('runs project commands in the current project, and asks which when there is none', async () => {
    let project: string | null = null;
    const runCommand = vi.fn<NonNullable<Platform['runCommand']>>(async () => good);
    const skills = new SkillRegistry({ capabilities: () => ['devtools'] });
    skills.registerMany(
      createPowerShellSkills({ runCommand } as unknown as Platform, undefined, {
        mode: () => 'doItPlus',
        readOutsideContent: () => false,
        projectDir: async () => project,
      }),
    );
    const ctx = { say() {}, confirm: async () => true } as SkillContext;
    const args = command('show the last 5 commits')!.args;
    const none = await skills.invoke('powershell.run', args, ctx);
    expect(none).toMatchObject({ ok: false, error: expect.stringContaining('Which project') });
    expect(runCommand).not.toHaveBeenCalled();
    project = 'D:\\Dev\\App';
    const done = await skills.invoke('powershell.run', args, ctx);
    expect(runCommand).toHaveBeenCalledWith('cmd', 'git log --oneline -5', 'D:\\Dev\\App');
    expect(done.message).toContain('(in D:\\Dev\\App)');
    expect(command('npm run lint')!.args.project).toBe('prefer');
  });
});

describe('the checks behind it', () => {
  it('only calls a plain read harmless', () => {
    for (const ok of ['ipconfig /all', 'git status', 'where git', 'whoami', 'dir', 'node -v', 'tasklist']) {
      expect(isHarmlessCommand('cmd', ok), ok).toBe(true);
    }
    for (const no of ['git push', 'git branch -D x', 'git diff --output=x', 'ipconfig /release', 'dir > x.txt', 'whoami & del x', 'echo %PATH%', 'npm test', 'git config x y']) {
      expect(isHarmlessCommand('cmd', no), no).toBe(false);
    }
  });

  it('is not fooled by cmd spelling', () => {
    expect(commandRefusal('cmd', 'd^el x')).not.toBeNull();
    expect(commandRefusal('cmd', '"del" x')).not.toBeNull();
    expect(commandRefusal('cmd', 'dir && "del" x')).not.toBeNull();
    expect(commandRefusal('cmd', 'git commit -m "kill the bug"')).toBeNull();
  });

  it('knows which commands need administrator, and when Windows said no', () => {
    expect(needsAdministrator('sfc /scannow')).toBe(true);
    expect(needsAdministrator('net start spooler')).toBe(true);
    expect(needsAdministrator('git status')).toBe(false);
    expect(windowsRefused('System error 5 has occurred.\n\nAccess is denied.')).toBe(true);
    expect(windowsRefused('npm ERR! missing script')).toBe(false);
  });
});

const good: ToolResult = { ok: true, stdout: 'out', stderr: '', exitCode: 0, truncated: false };

function setup(options: { full?: boolean; mode?: ExecutionMode; risky?: string | null; result?: ToolResult } = {}) {
  const state = { full: options.full ?? false, mode: options.mode ?? ('doIt' as ExecutionMode), outside: false };
  const runCommand = vi.fn<NonNullable<Platform['runCommand']>>(async () => options.result ?? good);
  const elevated = vi.fn(async () => good);
  const platform = {
    runCommand,
    fullAccess: { check: vi.fn(async () => options.risky ?? null), run: elevated },
  } as unknown as Platform;
  const skills = new SkillRegistry({ capabilities: () => (state.full ? ['devtools', 'full-access'] : ['devtools']) });
  const deps = { mode: () => state.mode, readOutsideContent: () => state.outside };
  const fullSkill = createFullAccessSkill(platform, deps);
  skills.register(fullSkill);
  skills.registerMany(createPowerShellSkills(platform, { isOn: () => state.full, skill: fullSkill }, deps));
  const skill = skills.get('powershell.run')!;
  const ctx = { say() {}, confirm: async () => true } as SkillContext;
  const kind = async (script: string, shell = 'cmd') => (await skill.preview!({ script, shell }, ctx)).kind;
  return { skills, skill, state, ctx, kind, runCommand, elevated };
}

describe('when it asks', () => {
  it('runs a plain read without a card in every mode', async () => {
    for (const mode of ['doIt', 'doItPlus', 'planFirst', 'confirmActions'] as const) {
      expect(await setup({ mode }).kind('git status'), mode).toBe('proceed');
    }
  });

  it('asks about anything else, except in Do It +', async () => {
    expect(await setup().kind('npm test')).toBe('ask');
    expect(await setup({ mode: 'planFirst' }).kind('npm test')).toBe('ask');
    expect(await setup({ mode: 'confirmActions' }).kind('npm test')).toBe('ask');
    expect(await setup({ mode: 'doItPlus' }).kind('npm test')).toBe('proceed');
  });

  it('still asks in Do It + about risky commands and after outside text', async () => {
    expect(await setup({ mode: 'doItPlus', risky: 'It publishes.' }).kind('npm publish')).toBe('ask');
    const s = setup({ mode: 'doItPlus' });
    s.state.outside = true;
    expect(await s.kind('npm test')).toBe('ask');
    expect(await s.kind('git status')).toBe('ask');
  });

  it('Full access runs without a card in Do It, and keeps asking in the asking modes', async () => {
    expect(await setup({ full: true }).kind('npm test')).toBe('proceed');
    expect(await setup({ full: true, mode: 'confirmActions' }).kind('npm test')).toBe('ask');
    // The Windows box is the one question for a risky command.
    expect(await setup({ full: true, mode: 'confirmActions', risky: 'It deletes.' }).kind('del x')).toBe('proceed');
  });
});

describe('what it runs and reports', () => {
  it('refuses a risky class without Full access and says whose rule that is', async () => {
    const s = setup();
    expect(s.skill.guard!({ script: 'del x', shell: 'cmd' })).toMatch(/Atlas’s own limit, not Windows/);
    expect((await s.skill.run({ script: 'del x', shell: 'cmd' }, s.ctx)).ok).toBe(false);
    expect(s.runCommand).not.toHaveBeenCalled();
  });

  it('runs it with Full access on, unelevated unless it needs administrator', async () => {
    const s = setup({ full: true });
    expect(s.skill.guard!({ script: 'del x', shell: 'cmd' })).toBeNull();
    await s.skill.run({ script: 'del x', shell: 'cmd' }, s.ctx);
    expect(s.runCommand).toHaveBeenCalledWith('cmd', 'del x', undefined);
    expect(s.elevated).not.toHaveBeenCalled();
    await s.skill.run({ script: 'sfc /scannow', shell: 'cmd' }, s.ctx);
    expect(s.elevated).toHaveBeenCalledWith('cmd', 'sfc /scannow', undefined);
  });

  it('never calls a failure a success, and names a Windows refusal as one', async () => {
    const s = setup({ result: { ok: false, stdout: '', stderr: 'Access is denied.', exitCode: 5, truncated: false } });
    const out = await s.skill.run({ script: 'mytool', shell: 'cmd' }, s.ctx);
    expect(out.ok).toBe(false);
    expect(out.error).toContain('exit code 5');
    expect(out.error).toContain('Windows refused it');
    expect(out.error).toContain('Access is denied.');
  });

  it('will not run something other than what was approved', async () => {
    const s = setup();
    const shown = await s.skill.preview!({ script: 'npm test', shell: 'cmd' }, s.ctx);
    const out = await s.skill.run({ script: 'npm publish', shell: 'cmd' }, { ...s.ctx, approvedPreview: (shown as { fingerprint: string }).fingerprint });
    expect(out.ok).toBe(false);
    expect(s.runCommand).not.toHaveBeenCalled();
  });

  it('works end to end through the engine with no model at all', async () => {
    const s = setup({ mode: 'doItPlus' });
    const engine = new Engine({ skills: s.skills, grammar, getExecutionMode: () => 'doItPlus' });
    const said: string[] = [];
    const outcome = await engine.ask('run npm test', { say: (t) => void said.push(t), confirm: async () => false });
    expect(outcome.ok).toBe(true);
    expect(s.runCommand).toHaveBeenCalledWith('cmd', 'npm test', undefined);
    expect(said.join('\n')).toContain('out');
  });
});
