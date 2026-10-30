/** B9: exit code, stderr and the END of long output (where the cause is) reach the model. */
import { describe, expect, test } from 'vitest';
import type { Platform, SkillContext } from '@atlas/core';
import { previewOutput } from '../src/skills/output-preview';
import { createDevToolsSkills } from '../src/skills/devtools-skills';

describe('previewOutput', () => {
  const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n');
  test('keeps the start and the end, and says what was left out', () => {
    const out = previewOutput(lines, 40);
    expect(out).toContain('line 1');
    expect(out).toContain('line 200');
    expect(out).toMatch(/160 lines left out/);
    expect(out.split('\n').length).toBe(41);
  });
  test('short output is untouched', () => expect(previewOutput('a\nb')).toBe('a\nb'));
});

describe('test.run on failure', () => {
  test('carries exit code, stderr and the final failure summary', async () => {
    const stdout = Array.from({ length: 300 }, (_, i) => `ok ${i}`).join('\n') + '\nFAIL math.test.ts > adds\nTests: 1 failed';
    const platform = {
      pathInfo: async () => ({ isDirectory: true }),
      listDir: async () => [],
      readTextFile: async () => '{"scripts":{"test":"x"}}',
      runDevTool: async () => ({ ok: false, stdout, stderr: 'AssertionError: expected 3 to be 4', exitCode: 1, truncated: false }),
    } as unknown as Platform;
    const skill = createDevToolsSkills(platform as never).find((s) => s.id === 'test.run')!;
    const r = await skill.run({ path: 'D:/p', system: 'npm' }, {} as SkillContext);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('Exit code 1');
    expect(r.error).toContain('AssertionError: expected 3 to be 4');
    expect(r.error).toContain('Tests: 1 failed');
  });
});
