/**
 * `powershell.run` — the general command tool: any cmd or PowerShell command, script or command-line
 * program, as the signed-in user. It needs no model (the grammar reaches it from typed commands) and is the
 * same tool a connected model or the developer agent uses, so there is one way commands run.
 *
 * Who decides what:
 *  - **Execution mode** decides when Atlas asks. A command it can tell only reads runs straight away. Do It +
 *    runs the others too, except the ones the native side calls risky (deleting, publishing, installing,
 *    security and so on). Every other mode shows the command first. Text Atlas just read from elsewhere (a web
 *    page, a file) always brings the card back.
 *  - **Full access off**: the refusal table (`safety/powershell-policy.ts`) and Allowed Folders apply, both
 *    repeated natively in `powershell.rs`. These are Atlas's own limits and are worded as such.
 *  - **Full access on**: those two limits are lifted. Commands still run as the normal user; only one that
 *    needs administrator rights goes to the elevated helper (`shell.full`), where Windows asks. Risky ones
 *    raise a native box this window cannot answer.
 *  - Time limit, capped output and the emergency stop apply to all of it.
 */

import { previewOutput } from './output-preview';
import type { CommandShell, ExecutionMode, Platform, Skill, SkillArgs, ToolResult } from '@atlas/core';
import { isHarmlessCommand, needsAdministrator, windowsRefused } from '../safety/command-checks';
import { isVerifiedReadOnly } from '../safety/powershell-readonly';
import { MAX_SCRIPT_CHARS, powershellRefusal } from '../safety/powershell-policy';

/** A short, stable fingerprint — enough to notice the script changed between card and run. */
function fingerprint(script: string, cwd: string): string {
  let h = 2166136261;
  const text = `${script}\n${cwd}`;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `ps:${text.length}:${h.toString(16)}`;
}


function createFencedSkill(platform: Platform): Skill {
  return {
    id: 'powershell.run',
    label: 'Run a command',
    icon: '🖥️',
    domain: 'powershell',
    description:
      'Run any Windows command, script or command-line tool (PowerShell or Command Prompt: git, cmake, compilers, package managers, application CLIs) and report its output and exit code. Use a dedicated action when there is one; otherwise use this. It runs as the signed-in user. With Full access off, Atlas refuses risky classes (deleting, registry, services, downloads, ending programs) and paths outside Allowed Folders. 10 minute limit; use terminal.open for something that keeps running.',
    needs: ['devtools'],
    risk: 'confirm',
    examples: ['run powershell: Get-ChildItem D:\\Dev | Select-Object Name, Length', 'run npm test'],
    params: {
      shell: {
        type: 'string',
        required: false,
        enum: ['powershell', 'cmd'],
        default: 'powershell',
        description: 'which shell the command is written for; cmd for programs such as git, npm or cmake',
      },
      script: {
        type: 'string',
        required: true,
        description: `the command or script to run (at most ${MAX_SCRIPT_CHARS} characters)`,
      },
      cwd: {
        type: 'string',
        required: false,
        description: 'the folder to start in; must be an allowed folder. Defaults to the home folder.',
      },
    },
    summarize: () => 'run a command',
    guard: (args) => (typeof args.script === 'string' && args.script.trim() ? powershellRefusal(args.script) : null),
    async preview(args) {
      const script = String(args.script ?? '');
      const refusal = powershellRefusal(script);
      if (refusal) return { kind: 'refuse', error: refusal };
      const cwd = String(args.cwd ?? '');
      return {
        kind: 'ask',
        question: 'Run this PowerShell script?',
        detail: `${script.trim()}${cwd ? `\n\n(starting in ${cwd})` : ''}`,
        fingerprint: fingerprint(script, cwd),
        // Only a script that the strict read-only parser accepts; Do It + alone honours it.
        autoInDoItPlus: isVerifiedReadOnly(script),
      };
    },
    async run(args, ctx) {
      const script = String(args.script ?? '');
      const cwd = String(args.cwd ?? '');
      const refusal = powershellRefusal(script);
      if (refusal) return { ok: false, error: refusal };
      // An approval is for the script that was shown.
      if (ctx.approvedPreview !== undefined && ctx.approvedPreview !== fingerprint(script, cwd)) {
        return { ok: false, error: 'That is not the script you approved, so I did not run it.' };
      }
      if (!platform.runPowerShell) return { ok: false, error: "I can't run PowerShell on this device." };
      try {
        const result = await platform.runPowerShell(script, cwd || undefined);
        const out = [result.stdout, result.stderr].filter((s) => s.trim()).join('\n');
        const body = out ? previewOutput(out, 60, { keepBlank: true }) : '(no output)';
        if (result.ok) {
          return { ok: true, message: `Done.\n\n${body}`, data: result };
        }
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

const shellOf = (args: SkillArgs): CommandShell => (args.shell === 'cmd' ? 'cmd' : 'powershell');
const shellName = (shell: CommandShell) => (shell === 'cmd' ? 'Command Prompt' : 'PowerShell');

const ATLAS_LIMIT = 'That is Atlas’s own limit, not Windows: turning on Full access in Settings → General lifts it.';

/** The refusal table, read the way each shell reads the script: `^` and a quoted command name are still the command. */
export function commandRefusal(shell: CommandShell, script: string): string | null {
  if (shell !== 'cmd') return powershellRefusal(script);
  return powershellRefusal(script.replace(/\^/g, '').replace(/(^|[&|(]\s*)"([^"\n]*)"/g, '$1$2'));
}

/** What happened, in words that separate Atlas's limits from Windows's and never call a failure a success. */
function report(shell: CommandShell, script: string, result: ToolResult, full: boolean) {
  const out = [result.stdout, result.stderr].filter((s) => s.trim()).join('\n');
  const body = out ? previewOutput(out, 60, { keepBlank: true }) : '(no output)';
  const ran = `${shellName(shell)}: ${script.trim()}`;
  if (result.ok) return { ok: true as const, message: `Done. ${ran}\n\n${body}`, data: result };
  let why = result.exitCode === null ? 'It did not finish.' : `It ended with exit code ${result.exitCode}.`;
  if (result.exitCode === null) why += ' For something that keeps running, ask me to run it in a terminal.';
  if (windowsRefused(out)) {
    why += full
      ? ' Windows refused it: it needs administrator rights. Say “run as admin: ” followed by the command.'
      : ' Windows refused it: it needs rights your account does not have here. With Full access on, I can ask Windows for administrator permission.';
  }
  return { ok: false as const, error: `${why} ${ran}\n\n${body}` };
}

export interface CommandDeps {
  mode: () => ExecutionMode;
  readOutsideContent: () => boolean;
  /** The current project's folder, for commands that belong in one. */
  projectDir?: () => Promise<string | null>;
}

const NEEDS_PROJECT = 'Which project? Say “use D:\\Dev\\MyApp as my project” once, then ask again.';

/** `args` with the folder filled in from the current project, or null when one is needed and there is none. */
async function placed(args: SkillArgs, deps?: CommandDeps): Promise<SkillArgs | null> {
  if (!args.project || args.cwd) return args;
  const dir = (await deps?.projectDir?.()) ?? null;
  if (dir) return { ...args, cwd: dir };
  return args.project === 'need' ? null : args;
}

/**
 * `full`: the Full access skill and its switch. With `platform.runCommand` (the desktop app) this skill runs
 * commands itself, as the normal user, and hands only administrator work to `full.skill`. `deps` is what lets
 * the execution mode decide when to ask; without it every command is shown first.
 */
export function createPowerShellSkills(
  platform: Platform,
  full?: { isOn: () => boolean; skill: Skill },
  deps?: CommandDeps,
): Skill[] {
  const fenced = createFencedSkill(platform);
  const through = (args: SkillArgs): SkillArgs => {
    const out: SkillArgs = { command: String(args.script ?? ''), shell: shellOf(args) };
    if (args.cwd) out.cwd = args.cwd;
    return out;
  };
  const isOn = () => full?.isOn() === true;
  /** Full access on, and this one cannot run without administrator rights (or there is no unelevated runner). */
  const elevated = (args: SkillArgs) => isOn() && (!platform.runCommand || needsAdministrator(String(args.script ?? '')));

  const skill: Skill = {
    ...fenced,
    params: {
      ...fenced.params,
      project: { type: 'string', required: false, enum: ['need', 'prefer'], description: 'start in the current project when no cwd is given' },
    },
    guard: (args) => {
      if (isOn() || typeof args.script !== 'string' || !args.script.trim()) return null;
      const refusal = commandRefusal(shellOf(args), args.script);
      if (!refusal) return null;
      return platform.runCommand && full ? `${refusal} ${ATLAS_LIMIT}` : refusal;
    },
    async preview(given, ctx) {
      const args = await placed(given, deps);
      if (!args) return { kind: 'refuse', error: NEEDS_PROJECT };
      if (elevated(args)) return full!.skill.preview!(through(args), ctx);
      // No general runner on this device: the plain PowerShell card and run, as it always was.
      if (!platform.runCommand) return fenced.preview!(args, ctx);
      const shell = shellOf(args);
      const script = String(args.script ?? '');
      const cwd = String(args.cwd ?? '');
      const refusal = isOn() ? null : commandRefusal(shell, script);
      if (refusal) return { kind: 'refuse', error: full ? `${refusal} ${ATLAS_LIMIT}` : refusal };
      const print = fingerprint(`${shell}:${script}`, cwd);
      const ask = (note = '') => ({
        kind: 'ask' as const,
        question: `Run this in ${shellName(shell)}?`,
        detail: `${script.trim()}${cwd ? `\n\n(starting in ${cwd})` : ''}${note}`,
        fingerprint: print,
        autoInDoItPlus: !deps && shell === 'powershell' && isVerifiedReadOnly(script),
      });
      if (!deps) return ask();
      // With Full access on, a risky command raises a Windows box of its own; asking here too would be two.
      const risky = platform.fullAccess ? await platform.fullAccess.check(shell, script) : 'unknown';
      if (isOn() && risky) return { kind: 'proceed', fingerprint: print };
      if (deps.readOutsideContent()) return ask('\n\n(I have just been reading text you did not write, so check that this is what you want.)');
      if (!risky && isHarmlessCommand(shell, script)) return { kind: 'proceed', fingerprint: print };
      const mode = deps.mode();
      if (!risky && (mode === 'doItPlus' || (isOn() && mode === 'doIt'))) return { kind: 'proceed', fingerprint: print };
      return ask(risky && risky !== 'unknown' ? `\n\n${risky}` : '');
    },
    async run(given, ctx) {
      const args = await placed(given, deps);
      if (!args) return { ok: false, error: NEEDS_PROJECT };
      if (elevated(args)) return full!.skill.run(through(args), ctx);
      const shell = shellOf(args);
      const script = String(args.script ?? '');
      const cwd = String(args.cwd ?? '');
      if (!platform.runCommand) {
        return shell === 'cmd' ? { ok: false, error: "I can't run Command Prompt commands on this device." } : fenced.run(args, ctx);
      }
      const refusal = isOn() ? null : commandRefusal(shell, script);
      if (refusal) return { ok: false, error: full ? `${refusal} ${ATLAS_LIMIT}` : refusal };
      if (ctx.approvedPreview !== undefined && ctx.approvedPreview !== fingerprint(`${shell}:${script}`, cwd)) {
        return { ok: false, error: 'That is not the command you approved, so I did not run it.' };
      }
      try {
        const out = report(shell, script, await platform.runCommand(shell, script, cwd || undefined), isOn());
        // Say where it ran when Atlas chose the folder, so a command in the wrong project is noticed.
        if (!given.cwd && cwd) return out.ok ? { ...out, message: `${out.message}\n\n(in ${cwd})` } : { ...out, error: `${out.error}\n\n(in ${cwd})` };
        return out;
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
  };
  return [skill];
}
