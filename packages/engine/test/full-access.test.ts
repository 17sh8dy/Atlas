import { describe, expect, it, vi } from 'vitest';
import type { ExecutionMode, Platform, Skill, SkillContext } from '@atlas/core';
import { SkillRegistry } from '../src/skills/registry';
import { createFullAccessSkill } from '../src/skills/full-access-skill';
import { createPowerShellSkills } from '../src/skills/powershell-skills';
import { parseAdminRequest, parsePowerShellRequest } from '../src/planner/app-grammar';
import { shelfFor } from '../src/universal/loop';

function setup(options: { on?: boolean; mode?: ExecutionMode; risky?: string | null } = {}) {
  const state = { on: options.on ?? true };
  const run = vi.fn(async () => ({ ok: true, stdout: 'done', stderr: '', exitCode: 0, truncated: false }));
  const platform = {
    fullAccess: { check: vi.fn(async () => options.risky ?? null), run },
    runPowerShell: vi.fn(),
  } as unknown as Platform;
  const skills = new SkillRegistry({ capabilities: () => (state.on ? ['devtools', 'full-access'] : ['devtools']) });
  const full = createFullAccessSkill(platform, {
    mode: () => options.mode ?? 'doIt',
    readOutsideContent: () => skills.readOutsideContentRecently(),
  });
  skills.register(full);
  skills.registerMany(createPowerShellSkills(platform, { isOn: () => state.on, skill: full }));
  const read: Skill = {
    id: 'research.open', label: 'Read a page', domain: 'research', description: 'x', risk: 'safe', params: {},
    run: async () => ({ ok: true }),
  };
  skills.register(read);
  const ctx = { say() {}, confirm: async () => true } as SkillContext;
  return { skills, full, run, state, ctx, platform };
}

const preview = async (s: ReturnType<typeof setup>, command = 'ipconfig /flushdns') =>
  s.full.preview!({ command, shell: 'cmd' }, s.ctx);

describe('full access', () => {
  it('is not offered, and says how to turn it on, while the switch is off', async () => {
    const s = setup({ on: false });
    expect(s.skills.available().map((k) => k.id)).not.toContain('shell.full');
    const result = await s.skills.invoke('shell.full', { command: 'whoami' }, s.ctx);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining('Settings') });
    expect(s.run).not.toHaveBeenCalled();
    expect(shelfFor('flush my dns', { skills: s.skills })).not.toContain('shell.full');
    s.state.on = true;
    expect(shelfFor('flush my dns', { skills: s.skills })).toContain('shell.full');
  });

  it('runs an ordinary command without asking', async () => {
    const s = setup();
    expect((await preview(s)).kind).toBe('proceed');
    expect((await preview(setup({ mode: 'doItPlus' }))).kind).toBe('proceed');
  });

  it('asks in the modes that ask about every change', async () => {
    for (const mode of ['confirmActions', 'planFirst'] as const) {
      expect((await preview(setup({ mode }))).kind).toBe('ask');
    }
  });

  it('asks after reading outside text, and for one request after that', async () => {
    const s = setup();
    s.skills.beginRequest();
    await s.skills.invoke('research.open', {}, s.ctx);
    expect((await preview(s)).kind).toBe('ask');
    s.skills.beginRequest();
    expect((await preview(s)).kind).toBe('ask');
    s.skills.beginRequest();
    expect((await preview(s)).kind).toBe('proceed');
  });

  it('treats a command that prints a file as outside text', async () => {
    const s = setup();
    s.skills.beginRequest();
    await s.skills.invoke('shell.full', { command: 'Get-Content C:\\x.txt' }, s.ctx);
    expect((await preview(s)).kind).toBe('ask');
  });

  it('leaves a risky command to the Windows box instead of asking twice', async () => {
    const s = setup({ risky: 'It deletes.', mode: 'confirmActions' });
    expect((await preview(s, 'del x')).kind).toBe('proceed');
  });

  it('refuses to run a command other than the one approved', async () => {
    const s = setup();
    const result = await s.full.run({ command: 'del y', shell: 'cmd' }, { ...s.ctx, approvedPreview: 'something else' });
    expect(result.ok).toBe(false);
    expect(s.run).not.toHaveBeenCalled();
  });

  it('takes over "run powershell" while on', async () => {
    const s = setup();
    await s.skills.invoke('powershell.run', { script: 'Restart-Service x' }, s.ctx);
    expect(s.run).toHaveBeenCalledWith('powershell', 'Restart-Service x', undefined);
    s.state.on = false;
    const fenced = await s.skills.invoke('powershell.run', { script: 'Restart-Service x' }, s.ctx);
    expect(fenced.ok).toBe(false);
  });

  it('understands being asked for by name', () => {
    expect(parseAdminRequest('run cmd: ipconfig /all')).toEqual({ shell: 'cmd', command: 'ipconfig /all' });
    expect(parseAdminRequest('cmd> dir')).toEqual({ shell: 'cmd', command: 'dir' });
    expect(parseAdminRequest('run as admin: sfc /scannow')).toEqual({ shell: 'cmd', command: 'sfc /scannow' });
    expect(parseAdminRequest('run powershell as admin: Get-Date')).toEqual({ shell: 'powershell', command: 'Get-Date' });
    expect(parseAdminRequest('run powershell: Get-Date')).toBeNull();
    expect(parsePowerShellRequest('run powershell: Get-Date')).toBe('Get-Date');
    expect(parseAdminRequest('how do I use cmd?')).toBeNull();
  });
});
