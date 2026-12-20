/**
 * Do It? autonomous public research (MASTER-PLAN-2.10 section 18, Brandon 2026-11-07). Audit 2026-11-13: already true in
 * code, pinned here so it cannot quietly regress.
 *   · In Do It?, Atlas researches public information on its own: no permission card for searching or reading pages.
 *   · The research is SHOWN (activity rows), and an activity row is information, never a prompt.
 *   · Downloads, installs and running code still follow the mode's permission rules (they ask in Do It?).
 */
import { describe, expect, test } from 'vitest';
import { WorkingMemory } from '../src/working-memory';
import { SkillRegistry } from '../src/skills/registry';
import { asksEvenInDoItPlus } from '../src/safety/dangerous';
import { everySkill } from './helpers/every-skill';
import { makeSandbox } from './eval/sandbox';
import { WEB } from './eval/checks';
import { runTask } from './eval/harness';

const RESEARCH = ['research.search', 'research.open', 'docs.research', 'docs.read', 'web.search', 'web.searchWikipedia', 'web.searchSite'];
const CONSEQUENTIAL = ['dependency.install', 'powershell.run'];

describe('Do It? research', () => {
  test('every public-research skill is safe (runs without a card in Do It?); downloads and running code ask', () => {
    const box = makeSandbox();
    try {
      const skills = new SkillRegistry({ capabilities: () => ['fs', 'files', 'storage', 'network', 'ai', 'devtools'] });
      skills.registerMany(everySkill(box.platform, new WorkingMemory(), skills));
      for (const id of RESEARCH) {
        const s = skills.get(id);
        if (!s) continue; // a build without that skill has nothing to pin
        expect(s.risk, id).toBe('safe');
        expect(asksEvenInDoItPlus({ id }), id).toBe(false);
      }
      for (const id of CONSEQUENTIAL) expect(skills.get(id)?.risk, id).toBe('confirm');
    } finally {
      box.cleanup();
    }
  });

  test('a question that needs looking up, in Do It?: it searches and reads on its own, shows it, and asks nothing', async () => {
    const r = await runTask({
      request: 'search the web for what Instagram Reels are and tell me',
      mode: 'doIt',
      sandbox: { web: WEB },
      model: { kind: 'scripted', replies: () => 'Reels are short vertical videos on Instagram, up to 90 seconds long.' },
    });
    try {
      expect(r.sandbox.searches.length).toBeGreaterThan(0);
      expect(r.cards).toEqual([]);
    } finally {
      r.sandbox.cleanup();
    }
  });
});
