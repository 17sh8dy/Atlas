/**
 * Plain English → a command, with no model: "what's using port 3000", "show the last 5 commits",
 * "create a python virtual environment".
 *
 * Every pattern is anchored to the whole request, so it may safely run ahead of the looser rules (which read
 * "stop all docker containers" as closing a window). Every value taken from the words is held to a strict
 * character set before it goes into a command, so a request cannot smuggle a second command in.
 *
 * It only chooses the command; `powershell.run` still decides whether and when it runs.
 */

import type { CommandShell } from '@atlas/core';

export interface PhraseCommand {
  script: string;
  shell: CommandShell;
  /** 'need': only makes sense inside a project. The current project is used, and asked for if there is none. */
  project?: 'need';
}

const cmd = (script: string): PhraseCommand => ({ shell: 'cmd', script });
const ps = (script: string): PhraseCommand => ({ shell: 'powershell', script });
const inProject = (c: PhraseCommand): PhraseCommand => ({ ...c, project: 'need' });

/* Values. None can start with "-" (it would be read as a switch) or carry shell syntax. */
const PACKAGE = String.raw`(@?[a-z0-9][\w.\/-]*(?:@[\w.^~-]+)?)`;
const HOST = String.raw`([a-z0-9][a-z0-9.-]*)`;
const FILE = String.raw`["']?((?:[a-z]:\\)?[\w][\w .\\/-]*\.[a-z0-9]{1,5})["']?`;

const quoted = (value: string) => (/\s/.test(value) ? `"${value}"` : value);
const port = (text: string): number | null => {
  const n = Number(text);
  return n >= 1 && n <= 65535 ? n : null;
};

const listeners = (n: number) => `Get-NetTCPConnection -LocalPort ${n} -State Listen | ForEach-Object { Get-Process -Id $_.OwningProcess } | Sort-Object -Unique Id | Format-Table Id, ProcessName, Path -AutoSize`;

type Build = (m: RegExpExecArray) => PhraseCommand | null;

const SHOW = String.raw`(?:show|list|display|get|check|see|print|tell me|give me|what(?:'s| is| are))(?: me)?(?: (?:my|the|all(?: the| my)?|any))?`;

const PHRASES: ReadonlyArray<readonly [string, Build]> = [
  /* Ports and network */
  [String.raw`(?:(?:what|which)(?: process| program| app)?(?:'s| is)? (?:using|on|listening on|holding)|(?:find|show|check) (?:what(?:'s| is) on )?)(?: the)? port (\d+)`, (m) => (port(m[1]!) ? ps(listeners(port(m[1]!)!)) : null)],
  [String.raw`(?:kill|stop|end|close|free(?: up)?|clear)(?: (?:whatever|what(?:'s| is)|the (?:process|program|app))(?: is)?(?: running| listening| using)?(?: on)?| (?:the )?(?:process|program) (?:on|using))?(?: the)? port (\d+)`, (m) =>
    port(m[1]!) ? ps(`Get-NetTCPConnection -LocalPort ${port(m[1]!)} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess }`) : null],
  [String.raw`(?:${SHOW} (?:open|listening) ports|what ports are (?:open|listening|in use))`, () => ps('Get-NetTCPConnection -State Listen | Sort-Object LocalPort | Format-Table LocalAddress, LocalPort, OwningProcess -AutoSize')],
  // Only the short form: "what is my public ip address" already has a skill of its own.
  [String.raw`what's my (?:public|external) ip`, () => cmd('nslookup myip.opendns.com resolver1.opendns.com')],
  [String.raw`${SHOW} mac address(?:es)?`, () => cmd('getmac /v')],
  [String.raw`(?:${SHOW} )?dns cache`, () => cmd('ipconfig /displaydns')],
  [String.raw`check (?:if|whether) ${HOST} is (?:reachable|up|online|responding)`, (m) => cmd(`ping -n 4 ${m[1]}`)],
  [String.raw`(?:test|check) (?:if )?port (\d+) (?:is (?:open|reachable) )?on ${HOST}`, (m) => (port(m[1]!) ? ps(`Test-NetConnection -ComputerName ${m[2]} -Port ${port(m[1]!)}`) : null)],
  [String.raw`${SHOW} firewall(?: status| state| profiles?)?`, () => ps('Get-NetFirewallProfile | Format-Table Name, Enabled, DefaultInboundAction, DefaultOutboundAction -AutoSize')],

  /* Windows itself */
  [String.raw`(?:scan|check|repair|fix|verify)(?: (?:my|the))? (?:windows|system) files|run (?:the )?system file checker`, () => cmd('sfc /scannow')],
  [String.raw`check(?: (?:my|the))? (?:windows(?: image)? health|component store)`, () => cmd('dism /online /cleanup-image /checkhealth')],
  [String.raw`(?:repair|fix|restore|clean up)(?: (?:my|the))? windows image`, () => cmd('dism /online /cleanup-image /restorehealth')],
  [String.raw`(?:check|scan)(?: (?:my|the))? (?:disk|drive)(?: ([a-z]):?)?(?: for errors)?|check for (?:disk|drive) errors(?: on ([a-z]):?)?`, (m) => cmd(`chkdsk ${(m[1] ?? m[2] ?? 'c').toUpperCase()}: /scan`)],
  [String.raw`(?:(?:what|which) version of windows(?: am i (?:running|on|using)| do i have| is this)?|${SHOW} windows version)`, () => ps('Get-CimInstance Win32_OperatingSystem | Format-List Caption, Version, BuildNumber, OSArchitecture')],
  [String.raw`(?:turn off|disable)(?: windows)? hibernat(?:e|ion)`, () => cmd('powercfg /hibernate off')],
  [String.raw`(?:turn on|enable)(?: windows)? hibernat(?:e|ion)`, () => cmd('powercfg /hibernate on')],
  [String.raw`(?:sync|resync|synchroni[sz]e)(?: (?:my|the))? (?:clock|time)`, () => cmd('w32tm /resync')],
  [String.raw`(?:refresh|update|force)(?: (?:my|the))? group policy`, () => cmd('gpupdate /force')],
  [String.raw`${SHOW} (?:usb devices|connected usb devices)`, () => ps("Get-PnpDevice -PresentOnly | Where-Object InstanceId -like 'USB*' | Format-Table FriendlyName, Status -AutoSize")],
  [String.raw`${SHOW} (?:local )?(?:users|user accounts)`, () => ps('Get-LocalUser | Format-Table Name, Enabled, LastLogon -AutoSize')],

  [String.raw`${SHOW} (?:gpu|graphics card)`, () => ps('Get-CimInstance Win32_VideoController | Format-List Name, DriverVersion, Status')],
  [String.raw`${SHOW} (?:pc'?s? |computer'?s? )?serial number`, () => ps('Get-CimInstance Win32_BIOS | Format-List SerialNumber, Manufacturer')],
  [String.raw`(?:${SHOW} path(?: variable| entries)?|what(?:'s| is) in (?:my|the) path(?: variable)?)`, () => cmd('path')],

  /* Packages */
  [String.raw`search (?:winget for ([\w.+-][\w .+-]*)|for ([\w.+-][\w .+-]*) (?:on|in|with) winget)`, (m) => cmd(`winget search ${quoted((m[1] ?? m[2])!.trim())}`)],
  [String.raw`(?:install|add) ${PACKAGE} (?:with|using|via|from) (npm|pnpm|yarn|pip)`, (m) => {
    const tool = m[2]!.toLowerCase();
    return tool === 'pip' ? inProject(cmd(`pip install ${m[1]}`)) : inProject(cmd(`${tool} ${tool === 'npm' ? 'install' : 'add'} ${m[1]}`));
  }],
  [String.raw`(npm|pnpm|pip) install ${PACKAGE} (?:globally)`, (m) => cmd(m[1]!.toLowerCase() === 'pip' ? `pip install ${m[2]}` : `${m[1]!.toLowerCase()} ${m[1]!.toLowerCase() === 'npm' ? 'install' : 'add'} -g ${m[2]}`)],
  [String.raw`(?:${SHOW} )?outdated (?:packages|dependencies)|check for outdated (?:packages|dependencies)`, () => inProject(cmd('npm outdated'))],
  [String.raw`${SHOW} (?:global(?:ly installed)? npm packages|npm global packages)`, () => cmd('npm list -g --depth=0')],
  [String.raw`${SHOW} (?:pip|python) packages`, () => cmd('pip list')],
  [String.raw`(?:update|upgrade) npm(?: itself)?`, () => cmd('npm install -g npm@latest')],
  [String.raw`(?:check|what(?:'s| is))(?: (?:my|the))? (node|npm|pnpm|python|git|cargo|rustc|cmake|docker|dotnet|java|go) version`, (m) => {
    const tool = m[1]!.toLowerCase();
    return cmd(tool === 'go' ? 'go version' : `${tool} --version`);
  }],

  /* Git */
  [String.raw`(?:${SHOW}) (?:last|latest|recent) (\d{1,3} )?commits`, (m) => inProject(cmd(`git log --oneline -${Number(m[1] ?? 10) || 10}`))],
  [String.raw`who (?:last )?(?:changed|edited|touched|modified) ${FILE}`, (m) => inProject(cmd(`git log --format="%h %an %ad %s" --date=short -10 -- ${quoted(m[1]!)}`))],
  [String.raw`undo (?:my |the )?last commit(?: but keep (?:my |the )?changes)?`, () => inProject(cmd('git reset --soft HEAD~1'))],
  [String.raw`(?:${SHOW}) git (?:config|settings)`, () => cmd('git config --list --show-origin')],
  [String.raw`clone (?:the )?(?:repo(?:sitory)? )?((?:https:\/\/|git@)[\w.\/:~@-]+)(?: (?:into|to) ([a-z]:\\[\w .\\-]+))?`, (m) => cmd(`git clone ${m[1]}${m[2] ? ` ${quoted(m[2])}` : ''}`)],

  /* Building */
  [String.raw`(?:create|make|set up|setup)(?: (?:a|the|an))?(?: new)? (?:python )?(?:virtual environment|venv)`, () => inProject(cmd('python -m venv .venv'))],
  [String.raw`configure (?:the |this )?(?:project (?:with )?)?cmake(?: project)?`, () => inProject(cmd('cmake -S . -B build'))],
  [String.raw`(?:build|compile)(?: (?:the|this|my))?(?: project)? (?:with|using) cmake|cmake build`, () => inProject(cmd('cmake -S . -B build && cmake --build build'))],
  [String.raw`compile ${FILE}`, (m) => {
    const file = m[1]!;
    const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
    const out = quoted(`${file.slice(0, file.lastIndexOf('.'))}.exe`);
    const source = quoted(file);
    const script = ext === 'c' ? `gcc ${source} -o ${out}` : /^(?:cpp|cc|cxx)$/.test(ext) ? `g++ ${source} -o ${out}` : ext === 'java' ? `javac ${source}` : ext === 'rs' ? `rustc ${source}` : null;
    return script ? inProject(cmd(script)) : null;
  }],

  /* Docker and WSL */
  [String.raw`${SHOW} (?:running )?(?:docker )?containers`, () => cmd('docker ps')],
  [String.raw`${SHOW} docker images`, () => cmd('docker images')],
  [String.raw`stop all (?:the |my )?(?:running )?(?:docker )?containers`, () => ps('docker ps -q | ForEach-Object { docker stop $_ }')],
  [String.raw`${SHOW} (?:wsl |linux )?(?:distros|distributions)`, () => cmd('wsl --list --verbose')],
];

const RULES: ReadonlyArray<readonly [RegExp, Build]> = PHRASES.map(([source, build]) => [
  new RegExp(String.raw`^(?:please\s+)?(?:${source.replace(/ /g, String.raw`\s+`)})(?:\s+(?:please|for me|now))?\s*[?.!]*$`, 'i'),
  build,
]);

/** The command a plain request means, or null. */
export function parseCommandPhrase(raw: string): PhraseCommand | null {
  const text = raw.trim().replace(/[’]/g, "'");
  for (const [rule, build] of RULES) {
    const m = rule.exec(text);
    if (m) return build(m);
  }
  return null;
}

/** The commands above that only read, exactly as written, so they run without a card. */
const READS: readonly RegExp[] = [
  /^Get-NetTCPConnection -LocalPort \d+ -State Listen \| ForEach-Object \{ Get-Process -Id \$_\.OwningProcess \} \| Sort-Object -Unique Id \| Format-Table Id, ProcessName, Path -AutoSize$/,
  /^Get-NetTCPConnection -State Listen \| Sort-Object LocalPort \| Format-Table LocalAddress, LocalPort, OwningProcess -AutoSize$/,
  /^Get-NetFirewallProfile \| Format-Table Name, Enabled, DefaultInboundAction, DefaultOutboundAction -AutoSize$/,
  /^Get-CimInstance Win32_OperatingSystem \| Format-List Caption, Version, BuildNumber, OSArchitecture$/,
  /^Get-PnpDevice -PresentOnly \| Where-Object InstanceId -like 'USB\*' \| Format-Table FriendlyName, Status -AutoSize$/,
  /^Get-CimInstance Win32_VideoController \| Format-List Name, DriverVersion, Status$/,
  /^Get-CimInstance Win32_BIOS \| Format-List SerialNumber, Manufacturer$/,
  /^path$/,
  /^Get-LocalUser \| Format-Table Name, Enabled, LastLogon -AutoSize$/,
  /^nslookup myip\.opendns\.com resolver1\.opendns\.com$/,
  /^(?:getmac \/v|ipconfig \/displaydns|pip list|npm list -g --depth=0|docker ps|docker images|wsl --list --verbose)$/,
  /^git log --oneline -\d+$/,
  /^git config --list --show-origin$/,
];

export function isPhraseRead(script: string): boolean {
  return READS.some((r) => r.test(script.trim()));
}
