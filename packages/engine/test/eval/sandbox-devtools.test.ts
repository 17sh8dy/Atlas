/**
 * The eval sandbox's project tools (2.10 M0). `detectProject` and `runDevTool` were missing, so `cd-fix` and
 * `h-mul-bug` failed on "is not a function" instead of on their merits. `runDevTool` runs code the model under test
 * may have written, so the confinement checks below matter as much as the happy path.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { BUGGY_PROJECT } from './checks';
import { makeSandbox, type Sandbox } from './sandbox';

let box: Sandbox | undefined;
afterEach(() => {
  box?.cleanup();
  box = undefined;
});

describe('eval sandbox: project tools', () => {
  it('detects an npm project and its scripts', async () => {
    box = makeSandbox({ files: BUGGY_PROJECT });
    const info = await box.platform.detectProject!(box.path('app'));
    expect(info.systems).toEqual(['npm']);
    expect(info.npmScripts).toEqual(['test']);
    expect(info.isGitRepo).toBe(false);
  });

  it('finds no system in a folder without marker files', async () => {
    box = makeSandbox({ files: { 'notes/a.txt': 'x' } });
    expect((await box.platform.detectProject!(box.path('notes'))).systems).toEqual([]);
  });

  it('runs the failing test, then passes once the bug is fixed', async () => {
    box = makeSandbox({ files: BUGGY_PROJECT });
    const failing = await box.platform.runDevTool!(box.path('app'), 'npm-test');
    expect(failing.ok).toBe(false);
    expect(failing.exitCode).not.toBe(0);
    expect(failing.stderr).toMatch(/AssertionError|Expected values/);
    writeFileSync(box.path('app/calc.js'), BUGGY_PROJECT['app/calc.js']!.replace('a - b', 'a + b'), 'utf8');
    const passing = await box.platform.runDevTool!(box.path('app'), 'npm-test');
    expect(passing.ok).toBe(true);
    expect(passing.stdout).toMatch(/all tests passed/);
  });

  it('runs a file with node-run', async () => {
    box = makeSandbox({ files: { 'app/hi.js': "console.log('hi from sandbox')\n" } });
    const r = await box.platform.runDevTool!(box.path('app'), 'node-run', 'hi.js');
    expect(r.ok).toBe(true);
    expect(r.stdout).toMatch(/hi from sandbox/);
  });

  it('code it runs cannot read outside the sandbox', async () => {
    box = makeSandbox({ files: { 'app/peek.js': "require('fs').readFileSync(process.env.SystemRoot + '/win.ini'); console.log('ESCAPED')\n" } });
    const r = await box.platform.runDevTool!(box.path('app'), 'node-run', 'peek.js');
    expect(r.ok).toBe(false);
    expect(r.stdout).not.toMatch(/ESCAPED/);
  });

  it('code it runs cannot start another process', async () => {
    box = makeSandbox({ files: { 'app/spawn.js': "require('child_process').execSync('echo hi'); console.log('ESCAPED')\n" } });
    const r = await box.platform.runDevTool!(box.path('app'), 'node-run', 'spawn.js');
    expect(r.ok).toBe(false);
    expect(r.stdout).not.toMatch(/ESCAPED/);
  });

  it('refuses a script that is not "node <file>", a file outside the root, and other tools', async () => {
    box = makeSandbox({ files: { 'app/package.json': '{ "scripts": { "test": "rm -rf / && node t.js" } }' } });
    expect((await box.platform.runDevTool!(box.path('app'), 'npm-test')).stderr).toMatch(/only runs "node <file>"/);
    await expect(box.platform.runDevTool!(box.path('app'), 'node-run', '../../outside.js')).rejects.toThrow(/outside the allowed folders/);
    expect((await box.platform.runDevTool!(box.path('app'), 'cargo-test')).ok).toBe(false);
    expect(box.escapes).toEqual([]);
  });
});
