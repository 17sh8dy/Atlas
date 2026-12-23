/**
 * Recognising a command line with no model: "run npm install", "git log --oneline", "ipconfig /all",
 * "run D:\tools\build.bat". It only decides WHAT was typed; `powershell.run` decides whether it runs.
 *
 * Narrow on purpose, because "run steam" must still open Steam:
 *  - after "run"/"execute", a known command-line program with arguments that look like arguments, or any
 *    program given a flag ("mytool --verbose");
 *  - typed on its own (no verb), only known programs with such arguments;
 *  - "run command …", "$ …" or `backticks` say outright that it is a command.
 *
 * The default shell is Command Prompt: it runs `npm`, `pnpm` and friends directly, where PowerShell picks
 * their `.ps1` and Windows's default script policy blocks it. A `Verb-Noun` cmdlet goes to PowerShell.
 */

import type { CommandShell } from '@atlas/core';

export interface CommandRequest {
  shell: CommandShell;
  script: string;
  cwd?: string;
  /** A project tool typed with no folder: start in the current project when there is one. */
  project?: 'prefer';
}

const PROJECT_TOOLS = /^(?:git|npm|pnpm|yarn|cargo|cmake|ctest|make|ninja|msbuild|dotnet|go)(?:\.(?:exe|cmd))?\s/i;

/** Programs that print and finish, with no desktop app of the same name: fine with no arguments at all. */
const ALONE = new Set(['ipconfig', 'whoami', 'hostname', 'systeminfo', 'tasklist', 'getmac', 'netstat', 'ver', 'dir', 'tree']);

/** Program → the first words that make "program word …" a command rather than English. */
const SUBCOMMANDS: Readonly<Record<string, string>> = {
  git: 'add|bisect|blame|branch|checkout|cherry-pick|clean|clone|commit|config|describe|diff|fetch|grep|init|log|merge|mv|pull|push|rebase|reflog|remote|reset|restore|revert|rm|show|stash|status|submodule|switch|tag|worktree',
  npm: 'audit|ci|config|exec|init|install|i|link|list|ls|outdated|pack|publish|run|start|test|uninstall|update|version|view',
  pnpm: 'add|audit|build|dev|dlx|exec|install|i|lint|list|ls|outdated|publish|remove|run|start|test|typecheck|update',
  yarn: 'add|build|dev|install|lint|list|remove|run|start|test|upgrade',
  cargo: 'add|bench|build|check|clean|clippy|doc|fmt|init|install|new|publish|remove|run|test|tree|update',
  dotnet: 'add|build|clean|new|pack|publish|restore|run|test|tool',
  go: 'build|env|fmt|get|install|mod|run|test|version|vet',
  docker: 'build|compose|exec|images|info|inspect|logs|network|ps|pull|push|rm|rmi|run|start|stop|version|volume',
  kubectl: 'apply|config|delete|describe|exec|get|logs|version',
  gh: 'auth|browse|issue|pr|release|repo|run|workflow',
  winget: 'export|install|list|search|show|source|uninstall|upgrade',
  choco: 'install|list|search|uninstall|upgrade',
  scoop: 'install|list|search|uninstall|update',
  pip: 'check|download|freeze|install|list|show|uninstall',
  wsl: 'install|list|status|update',
  vercel: 'deploy|dev|env|link|logs|ls|pull|whoami',
  wrangler: 'deploy|dev|tail|whoami',
  terraform: 'apply|destroy|fmt|init|output|plan|validate',
  netsh: 'advfirewall|interface|int|wlan|winsock',
  sc: 'query|queryex|qc|start|stop|config|create|delete',
  net: 'start|stop|use|share|view|user|localgroup|statistics|config',
};

/** Other programs that are commands when what follows looks like arguments. */
const PROGRAMS = new Set([
  ...ALONE, ...Object.keys(SUBCOMMANDS),
  'node', 'python', 'py', 'deno', 'bun', 'npx', 'uv', 'rustc', 'rustup', 'java', 'javac', 'cmake', 'ctest', 'make', 'ninja', 'msbuild', 'cl', 'gcc', 'g++', 'clang',
  'ping', 'tracert', 'nslookup', 'pathping', 'arp', 'route', 'where', 'findstr', 'robocopy', 'xcopy', 'attrib', 'fc', 'comp', 'mklink', 'ssh', 'scp', 'curl', 'tar',
  'ffmpeg', 'ffprobe', 'code', 'sfc', 'dism', 'chkdsk', 'powercfg', 'gpupdate', 'driverquery', 'schtasks', 'reg', 'wmic', 'certutil', 'shutdown', 'taskkill',
]);

/** Cmdlet verbs, so "Get-ChildItem" is PowerShell and "cherry-pick" is not. */
const CMDLET = /^(?:get|set|new|remove|test|start|stop|restart|resolve|select|where|foreach|measure|sort|format|out|write|read|copy|move|rename|add|clear|import|export|convertto|convertfrom|invoke|compare|group|join|split|enable|disable|register|unregister|update|install|uninstall|find|show|wait)-[a-z]+$/i;

const FLAG = /(?:^|\s)(?:--?[a-z][\w-]*|\/[a-z?][\w:-]*)(?=$|\s|=)/i;

function clean(text: string): string {
  return text
    .trim()
    .replace(/\s+(?:for\s+me|please|now)\s*[.!]*$/i, '')
    .replace(/(?<=[\w"'\])])[!]+$/, '')
    .replace(/(?<=[a-z0-9"'])\.$/i, '')
    .trim();
}

/** "npm install" → is this a command line, judged by the program it starts with and what follows? */
function looksLikeCommand(text: string): CommandRequest | null {
  const [head = '', ...args] = text.split(/\s+/);
  const program = head.toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
  if (CMDLET.test(head)) return { shell: 'powershell', script: text };
  // "run notepad then type x" is two requests; each half is judged on its own.
  if (/\s(?:and\s+)?then\s/i.test(text.replace(/"[^"]*"|'[^']*'/g, ''))) return null;
  const rest = args.join(' ');
  if (!PROGRAMS.has(program)) {
    return /^[\w.+-]+$/.test(head) && /(?:^|\s)--?[a-z]/i.test(rest) ? { shell: 'cmd', script: text } : null;
  }
  if (!args.length) return ALONE.has(program) ? { shell: 'cmd', script: text } : null;
  const known = SUBCOMMANDS[program];
  const first = args[0]!.toLowerCase();
  const argumentLike =
    FLAG.test(rest) ||
    (known !== undefined && new RegExp(`^(?:${known})$`).test(first)) ||
    // A file, path or host: "python build.py", "cmake .", "code D:\x", "ping google.com".
    (args.length <= 3 && args.every((a) => /[.\\/:]/.test(a) || /^\d+$/.test(a))) ||
    (program === 'where' && args.length === 1 && !/^(?:is|are|was|do|did)$/.test(first));
  if (!argumentLike) return null;
  return PROJECT_TOOLS.test(text) && !/\b[a-z]:\\/i.test(text) ? { shell: 'cmd', script: text, project: 'prefer' } : { shell: 'cmd', script: text };
}

/** A script file named by its path: run it from its own folder. */
function scriptFile(text: string): CommandRequest | null {
  const m = /^(?:(?:the\s+)?(?:(?:python|batch|powershell|node)\s+)?(?:script|file)\s+)?["']?([a-z]:\\(?:[^"'<>|*?]*\\)?)([^"'<>|*?\\]+\.(ps1|bat|cmd|py|js))["']?$/i.exec(text);
  if (!m) return null;
  const [, folder, name, ext] = m as unknown as [string, string, string, string];
  const cwd = folder.length > 3 ? folder.slice(0, -1) : folder;
  const local = /\s/.test(name) ? `".\\${name}"` : `.\\${name}`;
  switch (ext.toLowerCase()) {
    case 'ps1':
      return { shell: 'powershell', script: /\s/.test(name) ? `& ${local}` : local, cwd };
    case 'py':
      return { shell: 'cmd', script: `python ${local}`, cwd };
    case 'js':
      return { shell: 'cmd', script: `node ${local}`, cwd };
    default:
      return { shell: 'cmd', script: local, cwd };
  }
}

/** "run …" / "execute …", or a line that says outright it is a command. */
export function parseRunRequest(raw: string): CommandRequest | null {
  const text = raw.trim();
  const said =
    /^(?:please\s+)?(?:run|execute)\s+(?:(?:the|this)\s+)?(?:(?:shell|console|terminal)\s+)?command\s*[:-]?\s+([\s\S]+)$/i.exec(text) ??
    /^\$\s+([\s\S]+)$/.exec(text) ??
    /^(?:please\s+)?(?:(?:run|execute)\s+)?`([^`]+)`$/i.exec(text);
  if (said?.[1]) {
    const script = said[1].trim().replace(/^`+|`+$/g, '').trim();
    if (!script) return null;
    return { shell: CMDLET.test(script.split(/\s+/)[0]!) ? 'powershell' : 'cmd', script };
  }
  const run = /^(?:please\s+)?(?:(?:can|could)\s+you\s+)?(?:run|execute)\s+([\s\S]+)$/i.exec(text);
  if (!run?.[1]) return null;
  const rest = clean(run[1]);
  // "run python game.py" and "run node app.js" have skills of their own.
  if (/^(?:python|py|node)\s+[^-]\S*\.(?:py|js|mjs|cjs)\b/i.test(rest)) return null;
  return scriptFile(rest) ?? looksLikeCommand(rest);
}

/** A command typed with no verb at all: "git log --oneline", "ipconfig /all". */
export function parseBareCommand(raw: string): CommandRequest | null {
  const text = clean(raw);
  const head = (text.split(/\s+/)[0] ?? '').toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
  if (!PROGRAMS.has(head) && !CMDLET.test(head)) return null;
  // "tree" and "ver" alone are fine; an English sentence that begins with "make" or "find" is not a command.
  return looksLikeCommand(text);
}
