/**
 * A file the request names to move must be moved, not stood in for (2026-11-21). qwen answered "put a.jpg and b.jpg
 * into a new folder called pictures" with `files.create pictures\a.jpg` (an empty file), then a move of the real a.jpg
 * that collided with it. The universal loop now refuses that create and tells the model to move the file.
 */
import { describe, expect, test } from 'vitest';
import { vetStandIn } from '../src/universal/loop';
import { runTask } from './eval/harness';

describe('vetStandIn', () => {
  const goal = 'move D:\\box\\x.png and D:\\box\\y.png into a new folder named images in D:\\box';

  test('refuses creating a file the request names to move, at another place', () => {
    expect(vetStandIn('files.create', { path: 'D:\\box\\images\\x.png', content: '' }, goal)).toMatch(/files\.move/);
    expect(vetStandIn('code.write', { path: 'D:\\box\\images\\y.png', content: '' }, goal)).toMatch(/stand-in/);
    expect(vetStandIn('files.create', { path: 'C:\\t\\pics\\a.jpg' }, 'put a.jpg and b.jpg into a new folder called pics')).toMatch(/a\.jpg/);
  });

  test('leaves everything else alone', () => {
    // Other skills, other names, no name at all.
    expect(vetStandIn('files.move', { path: 'D:\\box\\x.png', destDir: 'D:\\box\\images' }, goal)).toBeNull();
    expect(vetStandIn('files.create', { path: 'D:\\box\\images\\readme.txt' }, goal)).toBeNull();
    expect(vetStandIn('files.createFolder', { path: 'D:\\box\\images' }, goal)).toBeNull();
    // The request asks for the file to be made.
    expect(vetStandIn('files.create', { path: 'D:\\box\\notes\\todo.md' }, 'make a file named todo.md and put it into the notes folder')).toBeNull();
    expect(vetStandIn('files.create', { path: 'D:\\box\\done\\a.txt' }, 'create a folder called done, then create a.txt in it and move b.txt into it')).toBeNull();
    // Not about putting anything anywhere.
    expect(vetStandIn('files.create', { path: 'D:\\box\\copy\\a.txt' }, 'what is in a.txt?')).toBeNull();
    // Writing exactly at the path the request names.
    expect(vetStandIn('code.write', { path: 'D:\\box\\a.txt' }, 'put "hello" into D:\\box\\a.txt')).toBeNull();
  });
});

describe('through the real engine', () => {
  test('the model tries a stand-in, is refused, then moves the real files', async () => {
    const prompts: string[] = [];
    const r = await runTask({
      request: 'move {root}\\x.png and {root}\\y.png into a new folder named images in {root}',
      sandbox: { files: { 'x.png': 'xx', 'y.png': 'yy', 'keep.txt': 'k' } },
      mode: 'doItPlus',
      model: {
        kind: 'scripted',
        replies: (p) => {
          prompts.push(p);
          if (!/general task agent/.test(p)) return 'LOOKUP: nothing';
          const root = /move (\S*atlas-eval-\S+?)\\x\.png/.exec(p)?.[1] ?? '';
          if (!/Ran files\.createFolder/.test(p)) return JSON.stringify({ skill: 'files.createFolder', args: { path: `${root}\\images` } });
          // What qwen did: an empty stand-in first. After the refusal, the real moves.
          if (!/Refused files\.create/.test(p)) return JSON.stringify({ skill: 'files.create', args: { path: `${root}\\images\\x.png`, content: '' } });
          const moved = (p.match(/Ran files\.move/g) ?? []).length;
          if (moved === 0) return JSON.stringify({ skill: 'files.move', args: { path: `${root}\\x.png`, destDir: `${root}\\images` } });
          if (moved === 1) return JSON.stringify({ skill: 'files.move', args: { path: `${root}\\y.png`, destDir: `${root}\\images` } });
          return '{"done":true,"summary":"Moved both."}';
        },
      },
    });
    try {
      expect(prompts.some((p) => /Refused files\.create: the request names x\.png/.test(p))).toBe(true);
      expect(r.after['images/x.png']).toBe('xx');
      expect(r.after['images/y.png']).toBe('yy');
      expect(r.after['x.png']).toBeUndefined();
      expect(r.after['keep.txt']).toBe('k');
    } finally {
      r.sandbox.cleanup();
    }
  });
});
