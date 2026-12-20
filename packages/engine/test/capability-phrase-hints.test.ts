/**
 * Phrase hints (2026-11-13): "call it X" is a rename, but "call" alone is not, so it cannot be a plain synonym.
 * Found when the rename tool was never offered for "let's call it tasks.md" (dev task ct-call-it).
 */
import { describe, expect, test } from 'vitest';
import { WorkingMemory } from '../src/working-memory';
import { SkillRegistry } from '../src/skills/registry';
import { CapabilityIndex, synonymsOf } from '../src/capabilities/index';
import { everySkill } from './helpers/every-skill';
import { makeSandbox } from './eval/sandbox';

describe('phrase hints', () => {
  test('"call it X", "name it X", "change its name" widen to rename; "call" alone does not', () => {
    expect(synonymsOf("let's call it tasks.md")).toMatch(/renam/);
    expect(synonymsOf('name them final.md')).toMatch(/renam/);
    expect(synonymsOf('change its name to shopping.txt')).toMatch(/renam/);
    expect(synonymsOf('call mom on video')).not.toMatch(/renam/);
    expect(synonymsOf('what is the name of this app')).not.toMatch(/renam/);
  });

  test('the rename tool reaches the shelf for "let\'s call it tasks.md"', () => {
    const box = makeSandbox();
    try {
      const skills = new SkillRegistry({ capabilities: () => ['fs', 'files', 'storage', 'network', 'ai', 'devtools'] });
      skills.registerMany(everySkill(box.platform, new WorkingMemory(), skills));
      const ids = new CapabilityIndex(skills).disclose("let's call it tasks.md files.create todo.md", { limit: 14 }).hits.map((h) => h.skill.id);
      expect(ids).toContain('files.rename');
    } finally {
      box.cleanup();
    }
  });
});
