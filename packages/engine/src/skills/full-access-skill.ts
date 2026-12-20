/**
 * `shell.full` — any PowerShell or cmd command, as administrator. Exists only while the person has Full
 * access switched on (the `full-access` capability).
 *
 * "Asking when needed" is split in two:
 *
 *  - A command the native side recognises as risky (`full_access.rs`) raises a Windows box that nothing
 *    in this window can answer. This skill then does not ask as well.
 *  - Otherwise this skill asks only when the mode asks about every change (Plan First, Confirm Actions),
 *    or when the model has just read text the person did not write, which can carry instructions.
 *
 * Everything else runs straight away.
 */

import type { CommandShell, ExecutionMode, Platform, Skill, SkillArgs } from '@atlas/core';
import { previewOutput } from './output-preview';

export interface FullAccessDeps {
  mode: () => ExecutionMode;
  readOutsideContent: () => boolean;
}

function commandOf(args: SkillArgs): { shell: CommandShell; script: string; cwd: string | undefined; fingerprint: string } {
  const shell: CommandShell = args.shell === 'cmd' ? 'cmd' : 'powershell';
  const script = String(args.command ?? '');
  const cwd = args.cwd ? String(args.cwd) : undefined;
  return { shell, script, cwd, fingerprint: JSON.stringify([shell, script, cwd ?? '']) };
}

export function createFullAccessSkill(platform: Platform, deps: FullAccessDeps): Skill {
  return {
    id: 'shell.full',
    label: 'Run any command (full access)',
    icon: '🛡️',
    domain: 'powershell',
    description:
      'Run any PowerShell or Command Prompt (cmd) command on this PC with administrator rights and report what it printed. Use it for system tasks that no other action covers: network, repair and diagnostics commands, settings, services, registry, software. Prefer a dedicated action when there is one.',
    needs: ['full-access'],
    risk: 'confirm',
    examples: ['run cmd: ipconfig /flushdns', 'run as admin: sfc /scannow'],
    params: {
      command: { type: 'string', required: true, description: 'the exact command or script to run' },
      shell: {
        type: 'string',
        required: false,
        enum: ['powershell', 'cmd'],
        default: 'powershell',
        description: 'which shell the command is written for',
      },
      cwd: { type: 'string', required: false, description: 'the folder to start in. Defaults to the home folder.' },
    },
    summarize: () => 'run a command as administrator',
    async preview(args) {
      const { shell, script, fingerprint } = commandOf(args);
      if (!platform.fullAccess) return { kind: 'refuse', error: "I can't run commands with full access on this device." };
      // Windows will ask about this one itself; asking here too would be two questions for one command.
      if (await platform.fullAccess.check(shell, script)) return { kind: 'proceed', fingerprint };
      const mode = deps.mode();
      const outside = deps.readOutsideContent();
      if (!outside && mode !== 'planFirst' && mode !== 'confirmActions') return { kind: 'proceed', fingerprint };
      const note = outside
        ? '\n\n(I have just been reading text you did not write, so check that this is what you want.)'
        : '';
      return {
        kind: 'ask',
        question: `Run this in ${shell === 'cmd' ? 'Command Prompt' : 'PowerShell'} as administrator?`,
        detail: `${script.trim()}${note}`,
        fingerprint,
      };
    },
    async run(args, ctx) {
      const { shell, script, cwd, fingerprint } = commandOf(args);
      if (ctx.approvedPreview !== undefined && ctx.approvedPreview !== fingerprint) {
        return { ok: false, error: 'That is not the command you approved, so I did not run it.' };
      }
      if (!platform.fullAccess) return { ok: false, error: "I can't run commands with full access on this device." };
      try {
        const result = await platform.fullAccess.run(shell, script, cwd);
        const out = [result.stdout, result.stderr].filter((s) => s.trim()).join('\n');
        const body = out ? previewOutput(out, 60, { keepBlank: true }) : '(no output)';
        if (result.ok) return { ok: true, message: `Done.\n\n${body}`, data: result };
        return {
          ok: false,
          error: `${result.exitCode === null ? 'It did not finish.' : `It ended with exit code ${result.exitCode}.`}\n\n${body}`,
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
