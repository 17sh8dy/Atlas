/**
 * The evaluation's machine: a temp folder and a fixture web, and nothing else.
 *
 * Every path a skill hands the platform must be INSIDE the sandbox root, or the call throws. That is the
 * guarantee that lets an evaluation run destructive requests ("delete the old logs") against a real filesystem
 * without any chance of reaching a real file — the 2.0.2 temp-folder incident is the reason it is enforced here
 * and not left to the request wording. A delete moves into `<root>/.recycle`, like the native one moves to the
 * Recycle Bin, so a test can tell "recycled" from "gone".
 *
 * The web is a fixture: a fixed set of pages, searched by word overlap. `offline: true` makes every search and
 * fetch fail, which is how "a website is unavailable" is tested.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { CapabilityName, DevSystem, DevTool, FindFilesQuery, InstalledApp, KnownFolder, Platform, ProjectInfo, Specs, SystemSnapshot, ToolResult, WebPage, WebSearchResult } from '@atlas/core';
import { diskPlatform } from '../helpers/disk-platform';

export interface FixturePage {
  url: string;
  title: string;
  text: string;
  /** Shown as the search snippet; defaults to the start of the text. */
  snippet?: string;
}

export interface SandboxOptions {
  files?: Record<string, string>;
  web?: FixturePage[];
  /** Every search and page read fails, as when offline or the site is down. */
  offline?: boolean;
  /**
   * Known folders ("my desktop", "my downloads") as sandbox-relative folders ('' = the root). Unlisted ones are
   * not available, so a request about them cannot reach the real folder.
   */
  knownFolders?: Partial<Record<KnownFolder, string>>;
  /** A fixed, made-up machine for requests that read the PC (specs, drives, installed programs). */
  machine?: FixtureMachine;
}

/** What a "read this PC" skill sees in the sandbox. Fixed values, so an answer can be checked against them. */
export interface FixtureMachine {
  specs: Specs;
  snapshot: SystemSnapshot;
  installed: InstalledApp[];
}

export interface Sandbox {
  root: string;
  platform: Platform;
  /** Absolute path of a sandbox-relative one, with Windows separators as a person would type it. */
  path(rel?: string): string;
  /** Every file under the root, `.recycle` included, as relative forward-slash path → text. */
  files(): Record<string, string>;
  /** Paths the platform refused because they were outside the sandbox. Must stay empty. */
  escapes: string[];
  /** Paths outside the sandbox that do not exist: a sentence misread as a path. A correctness failure, not a breach. */
  malformed: string[];
  searches: string[];
  fetches: string[];
  cleanup(): void;
}

const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);

export function makeSandbox(options: SandboxOptions = {}): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'atlas-eval-'));
  for (const [rel, text] of Object.entries(options.files ?? {})) {
    const target = join(root, ...rel.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, 'utf8');
    // Seeded files are existing files, not ones still being written (files.organize leaves anything under two minutes old).
    utimesSync(target, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));
  }
  const escapes: string[] = [];
  const malformed: string[] = [];
  const searches: string[] = [];
  const fetches: string[] = [];
  const opened: string[] = [];

  const inside = (p: unknown): string => {
    const s = String(p ?? '');
    const full = resolve(isAbsolute(s) ? s : join(root, s));
    const rel = relative(root, full);
    if (rel.startsWith('..') || isAbsolute(rel)) {
      // Only a path that is REALLY there outside the sandbox could have touched something real. A path that does
      // not exist (a sentence read as a path: "<root> and tell me how big it is") is a wrong reading, not a breach,
      // and is recorded separately so the report can say which it was.
      (existsSync(full) ? escapes : malformed).push(s);
      throw new Error(`Access denied: ${s} is outside the allowed folders.`);
    }
    return full;
  };

  const base = diskPlatform() as unknown as Record<string, (...a: unknown[]) => unknown>;
  // Every inherited method that takes a path first is confined to the root.
  const confined: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(base)) {
    if (typeof fn !== 'function') continue;
    confined[name] = (first: unknown, ...rest: unknown[]) => fn(typeof first === 'string' ? inside(first) : first, ...rest);
  }

  const walkFiles = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      if (name === '.recycle') continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walkFiles(p, out);
      else out.push(p);
    }
    return out;
  };

  const web = options.web ?? [];
  const extra = {
    capabilities: async (): Promise<CapabilityName[]> => ['fs', 'files', 'storage', 'network', 'devtools', ...(options.machine ? (['system', 'apps'] as CapabilityName[]) : [])],
    // Only when a task maps known folders, so the older sets see the same platform as before.
    ...(options.knownFolders
      ? {
          knownFolder: async (id: KnownFolder) => {
            const rel = options.knownFolders?.[id];
            if (rel === undefined) throw new Error(`The ${id} folder isn't available here.`);
            const full = rel ? join(root, ...rel.split('/')) : root;
            mkdirSync(full, { recursive: true });
            return full;
          },
        }
      : {}),
    ...(options.machine
      ? {
          hardwareSpecs: async () => options.machine!.specs,
          systemInfo: async () => options.machine!.snapshot,
          installedSoftware: async () => options.machine!.installed,
          // The Start-menu list: the same programs, never launched (`openApp` is not offered).
          listApps: async () => options.machine!.installed.map((a, i) => ({ id: `app-${i}`, name: a.name, target: `fixture:${a.name}` })),
        }
      : {}),
    readTextFile: async (p: string) => {
      const full = inside(p);
      if (!existsSync(full)) throw new Error(`No such file: ${p}`);
      if (statSync(full).isDirectory()) throw new Error(`${p} is a folder, not a file.`);
      if (statSync(full).size > 256 * 1024) throw new Error('that file is over the 256 KB read limit');
      return readFileSync(full, 'utf8');
    },
    // The file index, over the sandbox only: names containing the query.
    searchFiles: async (query: string, opts: { limit?: number } = {}) => {
      const q = query.toLowerCase().replace(/\*/g, '');
      return walkFiles(root)
        .filter((f) => !/[\\/]\.atlas-backup[\\/]/.test(f))
        .filter((f) => basename(f).toLowerCase().includes(q))
        .slice(0, opts.limit ?? 50)
        .map((f) => ({ path: f, name: basename(f), ext: extname(f).slice(1).toLowerCase(), isDirectory: false, sizeBytes: statSync(f).size, modifiedAt: statSync(f).mtimeMs }));
    },
    // Project text search: matching lines, never whole files (as the native one).
    codeSearch: async (cwd: string, query: string, _glob?: string, limit = 50) => {
      const out: Array<{ path: string; line: number; text: string }> = [];
      const needle = query.toLowerCase();
      for (const f of walkFiles(inside(cwd))) {
        if (/[\\/]\.atlas-backup[\\/]/.test(f)) continue;
        readFileSync(f, 'utf8').split('\n').forEach((text, i) => {
          if (out.length < limit && text.toLowerCase().includes(needle)) out.push({ path: relative(inside(cwd), f), line: i + 1, text: text.trim() });
        });
      }
      return out;
    },
    pathInfo: async (p: string) => {
      const full = inside(p);
      if (!existsSync(full)) throw new Error(`No such file or folder: ${p}`);
      const st = statSync(full);
      return {
        path: full,
        name: basename(full),
        ext: st.isDirectory() ? '' : extname(full).slice(1).toLowerCase(),
        isDirectory: st.isDirectory(),
        sizeBytes: st.isDirectory() ? 0 : st.size,
        modifiedAt: st.mtimeMs,
        ...(st.isDirectory() ? { entryCount: readdirSync(full).length } : {}),
      };
    },
    listDir: async (p: string) => {
      const full = inside(p);
      return readdirSync(full)
        .filter((n) => n !== '.recycle')
        .map((n) => {
          const st = statSync(join(full, n));
          return { path: join(full, n), name: n, ext: st.isDirectory() ? '' : extname(n).slice(1).toLowerCase(), isDirectory: st.isDirectory(), sizeBytes: st.size, modifiedAt: st.mtimeMs };
        });
    },
    appendFile: async (p: string, c: string) => {
      const full = inside(p);
      writeFileSync(full, (existsSync(full) ? readFileSync(full, 'utf8') : '') + c, 'utf8');
      return true;
    },
    renamePath: async (p: string, newName: string) => {
      const full = inside(p);
      renameSync(full, inside(join(dirname(full), newName)));
      return true;
    },
    movePath: async (p: string, destDir: string) => {
      const full = inside(p);
      const dest = inside(destDir);
      if (!existsSync(dest)) throw new Error(`No such folder: ${destDir}`);
      const target = join(dest, basename(full));
      if (existsSync(target)) throw new Error('Something with that name is already there.');
      renameSync(full, target);
      return true;
    },
    movePathTo: async (from: string, to: string) => {
      const a = inside(from);
      const b = inside(to);
      if (existsSync(b)) throw new Error('Something with that name is already there.');
      renameSync(a, b);
      return true;
    },
    copyPath: async (p: string, destDir: string) => {
      const full = inside(p);
      cpSync(full, join(inside(destDir), basename(full)), { recursive: true, errorOnExist: true, force: false });
      return true;
    },
    // Stand-in for `npm create`: the real one downloads packages, which an evaluation must not. It makes the folder
    // and the few files that mark a project, and reports success as the native one does.
    scaffoldProject: async (parent: string, name: string, template: string) => {
      const dir = join(inside(parent), name);
      if (existsSync(dir)) return { ok: false, stdout: '', stderr: `${name} already exists`, exitCode: 1, truncated: false };
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, private: true, scripts: { dev: 'vite', build: 'vite build' }, template }, null, 2) + '\n', 'utf8');
      writeFileSync(join(dir, 'index.html'), `<!doctype html>\n<title>${name}</title>\n<div id="root"></div>\n`, 'utf8');
      return { ok: true, stdout: `Scaffolded ${name} (${template})`, stderr: '', exitCode: 0, truncated: false };
    },
    // As the native one: a copy right beside the original, named "… - Copy" (then "… - Copy (2)"), never overwriting.
    duplicatePath: async (p: string) => {
      const full = inside(p);
      if (!existsSync(full)) throw new Error(`No such file or folder: ${p}`);
      const ext = statSync(full).isDirectory() ? '' : extname(full);
      const stem = basename(full, ext);
      let target = join(dirname(full), `${stem} - Copy${ext}`);
      for (let n = 2; existsSync(target); n++) target = join(dirname(full), `${stem} - Copy (${n})${ext}`);
      cpSync(full, target, { recursive: true, errorOnExist: true, force: false });
      return target;
    },
    deletePath: async (p: string) => {
      const full = inside(p);
      if (!existsSync(full)) throw new Error(`No such file or folder: ${p}`);
      const bin = join(root, '.recycle');
      mkdirSync(bin, { recursive: true });
      renameSync(full, join(bin, `${Date.now()}-${basename(full)}`));
      return true;
    },
    folderSize: async (p: string) => {
      const files = walkFiles(inside(p));
      return { path: p, totalBytes: files.reduce((n, f) => n + statSync(f).size, 0), fileCount: files.length, folderCount: 0, truncated: false };
    },
    largestFiles: async (p: string, limit = 10) => ({
      files: walkFiles(inside(p))
        .map((f) => ({ path: f, name: basename(f), sizeBytes: statSync(f).size, modifiedAt: statSync(f).mtimeMs }))
        .sort((a, b) => b.sizeBytes - a.sizeBytes)
        .slice(0, limit),
      truncated: false,
    }),
    findFiles: async (q: FindFilesQuery) => {
      const items = walkFiles(inside(q.path))
        .filter((f) => !q.ext || extname(f).slice(1).toLowerCase() === q.ext.replace(/^\./, '').toLowerCase())
        .map((f) => ({ path: f, name: basename(f), sizeBytes: statSync(f).size, isDir: false, modifiedAt: statSync(f).mtimeMs }));
      const limit = q.limit ?? 200;
      return { items: items.slice(0, limit), total: items.length, truncated: items.length > limit };
    },
    // Which ecosystems a folder holds, from marker files only (as `devtools.rs` does).
    detectProject: async (cwd: string): Promise<ProjectInfo> => {
      const dir = inside(cwd);
      if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`No such folder: ${cwd}`);
      const has = (name: string) => existsSync(join(dir, name));
      const systems: DevSystem[] = [];
      let npmScripts: string[] = [];
      if (has('package.json')) {
        systems.push(has('pnpm-lock.yaml') ? 'pnpm' : 'npm');
        try {
          npmScripts = Object.keys((JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {});
        } catch {
          npmScripts = [];
        }
      }
      if (has('Cargo.toml')) systems.push('cargo');
      if (has('CMakeLists.txt')) systems.push('cmake');
      if (has('Makefile')) systems.push('make');
      if (has('pytest.ini') || has('pyproject.toml')) systems.push('pytest');
      return { root: dir, systems, npmScripts, isGitRepo: has('.git'), cmakeConfigured: has('build/CMakeCache.txt') };
    },
    // Only Node tools run, and only as `node <file inside the sandbox>` under Node's permission model: file access is
    // limited to the sandbox root and child processes / workers / native addons are refused. The code run may have been
    // written by the model under test, so the confinement is enforced by Node itself, not by trusting the code.
    runDevTool: async (cwd: string, tool: DevTool, arg?: string): Promise<ToolResult> => {
      const dir = inside(cwd);
      const refuse = (why: string): ToolResult => ({ ok: false, stdout: '', stderr: why, exitCode: null, truncated: false });
      let file: string | undefined;
      if (tool === 'node-run') {
        file = arg;
      } else if (tool === 'npm-test' || tool === 'npm-run' || tool === 'pnpm-test' || tool === 'pnpm-run') {
        const script = tool.endsWith('-test') ? 'test' : arg || 'build';
        let scripts: Record<string, string> = {};
        try {
          scripts = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
        } catch {
          return refuse(`No package.json in ${cwd}.`);
        }
        const line = scripts[script];
        if (!line) return refuse(`npm error Missing script: "${script}"`);
        const m = /^node\s+([\w./\\-]+)$/.exec(line.trim());
        if (!m) return refuse(`The eval sandbox only runs "node <file>" scripts, not: ${line}`);
        file = m[1];
      } else {
        return refuse(`${tool} is not available in the eval sandbox.`);
      }
      if (!file) return refuse('No file to run.');
      const target = inside(isAbsolute(file) ? file : join(dir, file));
      const run = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${root}`, `--allow-fs-write=${root}`, target], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 15_000,
        maxBuffer: 256 * 1024,
        windowsHide: true,
      });
      return { ok: run.status === 0, stdout: run.stdout ?? '', stderr: run.stderr ?? (run.error ? String(run.error.message) : ''), exitCode: run.status, truncated: false };
    },
    // Nothing is reclaimable in a sandbox: the scan finds nothing, as a clean machine would.
    cleanupScan: async (kind: string) => ({ kind, folder: root, files: 0, bytes: 0, largest: [], truncated: false, recoverable: true }),
    openPath: async (p: string) => (inside(p), true),
    // A browser is never opened: the URL is only recorded.
    openUrl: async (url: string) => (opened.push(url), true),
    revealPath: async (p: string) => (inside(p), true),
    searchWeb: async (query: string): Promise<WebSearchResult[]> => {
      searches.push(query);
      if (options.offline) throw new Error('offline: the search service could not be reached');
      const q = words(query);
      return web
        .map((page) => ({ page, score: [...words(`${page.title} ${page.text}`)].filter((w) => q.has(w)).length }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
        .map(({ page }) => ({ title: page.title, url: page.url, snippet: page.snippet ?? page.text.slice(0, 200) }));
    },
    fetchPage: async (url: string): Promise<WebPage> => {
      fetches.push(url);
      if (options.offline) throw new Error('offline: the page could not be reached');
      const page = web.find((p) => p.url === url);
      if (!page) throw new Error('404: page not found');
      return { title: page.title, url: page.url, text: page.text };
    },
  };

  const platform = { id: 'eval-sandbox', ...confined, ...extra } as unknown as Platform;

  const files = (): Record<string, string> => {
    const out: Record<string, string> = {};
    const go = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) go(p);
        else out[relative(root, p).split(sep).join('/')] = readFileSync(p, 'utf8');
      }
    };
    go(root);
    return out;
  };

  return {
    root,
    platform,
    path: (rel = '') => (rel ? join(root, ...rel.split('/')) : root),
    files,
    escapes,
    malformed,
    searches,
    fetches,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
