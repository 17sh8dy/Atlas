/**
 * Three small questions about a command line, asked by `powershell.run` (the general command tool):
 * is it harmless to run without asking, does it need administrator rights, and did Windows (rather than
 * Atlas) refuse it?
 */

import type { CommandShell } from '@atlas/core';
import { powershellRefusal } from './powershell-policy';
import { isVerifiedReadOnly } from './powershell-readonly';
import { isPhraseRead } from '../planner/command-phrases';

/** Anything that could chain, redirect, expand or substitute. One of these and it is not "just a read". */
const SHELL_SYNTAX = /[|;&<>$`(){}^%!\r\n]/;

const VERSIONED = new Set(['git', 'node', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'python', 'py', 'pip', 'cargo', 'rustc', 'dotnet', 'go', 'java', 'javac', 'cmake', 'docker', 'gh', 'winget', 'ffmpeg', 'code']);

/** Program → are these arguments ones that only read? */
const READ_ONLY: Readonly<Record<string, (args: string[]) => boolean>> = {
  ipconfig: (a) => a.every((x) => /^\/(?:all|displaydns)$/i.test(x)),
  whoami: (a) => a.every((x) => /^\/(?:user|groups|priv|all)$/i.test(x)),
  hostname: (a) => a.length === 0,
  ver: (a) => a.length === 0,
  systeminfo: (a) => a.length === 0,
  getmac: (a) => a.every((x) => /^\/(?:v|fo|list|table|csv)$/i.test(x)),
  tasklist: (a) => a.every((x) => /^(?:\/(?:v|svc|m|fo|nh)|list|table|csv)$/i.test(x)),
  netstat: (a) => a.every((x) => /^(?:-[abefnoqrstxy]+|\d+|tcp|udp)$/i.test(x)),
  ping: (a) => a.length > 0 && a.every((x) => /^(?:-[n4 6a]|\d+|[a-z0-9.:-]+)$/i.test(x)),
  tracert: (a) => a.length > 0 && a.every((x) => /^(?:-[d46h]|\d+|[a-z0-9.:-]+)$/i.test(x)),
  nslookup: (a) => a.length > 0 && a.every((x) => /^[a-z0-9._:=-]+$/i.test(x)),
  where: (a) => a.length === 1 && /^[\w.+-]+$/.test(a[0]!),
  dir: (a) => a.every((x) => /^(?:\/[a-z:-]+|"[^"]*"|[\w.\\/:-]+)$/i.test(x)),
  tree: (a) => a.every((x) => /^(?:\/[fa]|"[^"]*"|[\w.\\/:-]+)$/i.test(x)),
  git: (a) => {
    const [sub, ...rest] = a;
    if (!sub || rest.some((x) => /^--(?:output|ext-diff|exec)/i.test(x))) return false;
    if (/^(?:status|log|diff|show)$/.test(sub)) return true;
    if (sub === 'branch') return rest.every((x) => /^(?:-[avr]+|--all|--list)$/.test(x));
    if (sub === 'remote') return rest.every((x) => x === '-v');
    return false;
  },
};

/** True only for a command Atlas can tell only reads. Anything it does not recognise is false. */
export function isHarmlessCommand(shell: CommandShell, script: string): boolean {
  const line = script.trim();
  if (!line || line.length > 300 || powershellRefusal(line) !== null) return false;
  if (isPhraseRead(line) || (shell === 'powershell' && isVerifiedReadOnly(line))) return true;
  if (SHELL_SYNTAX.test(line)) return false;
  const [head = '', ...args] = line.split(/\s+/);
  const program = head.toLowerCase().replace(/\.(?:exe|cmd)$/, '');
  if (VERSIONED.has(program) && args.length === 1 && /^(?:--version|-v|-V)$/.test(args[0]!)) return true;
  // In PowerShell `dir`, `where` and `tree` are aliases or other things; only programs mean the same there.
  if (shell === 'powershell' && /^(?:dir|where|ver)$/.test(program)) return false;
  return Object.prototype.hasOwnProperty.call(READ_ONLY, program) && READ_ONLY[program]!(args);
}

const NEEDS_ADMIN =
  /(?:^|[&|;]\s*)(?:sfc\s+\/|dism(?:\.exe)?\s+\/online|chkdsk\b[^&|;]*\/(?:[frx]\b|scan)|powercfg\s+\/h(?:ibernate)?\b|w32tm\s+\/resync|bcdedit\b|diskpart\b|netsh\s+(?:winsock|int\s+ip|advfirewall\s+set|interface\s+set)|reg(?:\.exe)?\s+(?:add|delete|import)\s+"?hklm|sc(?:\.exe)?\s+(?:create|config|delete|start|stop)\b|net\s+(?:start|stop)\s+\S|(?:start|stop|restart|set)-service\b|enable-windowsoptionalfeature\b|disable-windowsoptionalfeature\b)/i;

/** Commands Windows only lets an administrator run. With Full access on, these go to the elevated helper. */
export function needsAdministrator(script: string): boolean {
  return NEEDS_ADMIN.test(script.trim());
}

const WINDOWS_DENIED =
  /access (?:is )?denied|requires elevation|requested operation requires|must be (?:run|an) (?:as )?administrator|run(?:ning)? as administrator|unauthorizedaccessexception|system error 5\b|0x80070005|error:? 740\b|you do not have sufficient privilege|elevated permissions/i;

/** Did the failure come from Windows's own permissions (not from a rule of Atlas's)? */
export function windowsRefused(output: string): boolean {
  return WINDOWS_DENIED.test(output);
}
