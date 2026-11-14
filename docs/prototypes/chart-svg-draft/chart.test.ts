/**
 * 2.10 P5: charts and flow diagrams drawn by code from the data given, sanitised, saved as .svg.
 */
import { describe, expect, test } from 'vitest';
import type { Platform, SkillContext } from '@atlas/core';
import { chartSvg, checkChart, esc, flowSvg, niceStep, parseValues, splitList } from '../src/general/chart';
import { sanitizeSvg } from '../src/general/sketch';
import { createChartSkills } from '../src/skills/chart-skills';

const ctx = {} as SkillContext;

function platform() {
  const files = new Map<string, string>();
  const p = {
    files,
    createFile: async (path: string, text: string) => (files.set(path, text), true),
    createFolder: async () => true,
    knownFolder: async () => 'C:\\Users\\me\\Pictures',
  };
  return p as unknown as Platform & { files: Map<string, string> };
}

const skill = (p: Platform, id: string) => createChartSkills(p).find((s) => s.id === id)!;

describe('reading the data', () => {
  test('lists split on newlines, bars, semicolons or commas', () => {
    expect(splitList('Jan, Feb, Mar')).toEqual(['Jan', 'Feb', 'Mar']);
    expect(splitList('a | b|c')).toEqual(['a', 'b', 'c']);
    expect(splitList('x\ny\n\nz')).toEqual(['x', 'y', 'z']);
  });
  test('values must all be numbers', () => {
    expect(parseValues('3, 5, 12.5, -2, 40%')).toEqual([3, 5, 12.5, -2, 40]);
    expect(parseValues('3, five')).toBeNull();
  });
  test('nice axis steps', () => {
    expect(niceStep(12)).toBe(5);
    expect(niceStep(100)).toBe(20);
    expect(niceStep(0.3)).toBeCloseTo(0.1);
  });
  test('labels and numbers must pair up; a pie needs something positive', () => {
    expect(checkChart({ kind: 'bar', labels: ['a'], values: [1, 2] }).ok).toBe(false);
    expect(checkChart({ kind: 'pie', labels: ['a', 'b'], values: [1, -1] }).ok).toBe(false);
    expect(checkChart({ kind: 'pie', labels: ['a'], values: [0] }).ok).toBe(false);
    expect(checkChart({ kind: 'line', labels: [], values: [] }).ok).toBe(false);
    expect(checkChart({ kind: 'bar', labels: ['a', 'b'], values: [1, 2] }).ok).toBe(true);
  });
});

describe('the drawing is exact and safe', () => {
  test('every chart kind and the flow diagram pass the sanitiser unchanged in substance', () => {
    for (const kind of ['bar', 'line', 'pie'] as const) {
      const r = sanitizeSvg(chartSvg({ kind, title: 'Sales', labels: ['Jan', 'Feb', 'Mar'], values: [3, 5, 12] }));
      expect(r.ok, kind).toBe(true);
    }
    expect(sanitizeSvg(flowSvg(['Plan', 'Build', 'Test'], 'Release')).ok).toBe(true);
    expect(sanitizeSvg(flowSvg(['1', '2', '3', '4', '5', '6', '7'])).ok).toBe(true);
  });

  test('bar heights are proportional to the numbers (the 12 bar is four times the 3 bar)', () => {
    const svg = chartSvg({ kind: 'bar', labels: ['a', 'b', 'c'], values: [3, 6, 12] });
    const heights = [...svg.matchAll(/<rect x="[\d.]+" y="[\d.]+" width="[\d.]+" height="([\d.]+)" fill="#4C78A8"/g)].map((m) => Number(m[1]));
    expect(heights).toHaveLength(3);
    expect(heights[2]! / heights[0]!).toBeCloseTo(4, 1);
    expect(heights[1]! / heights[0]!).toBeCloseTo(2, 1);
  });

  test('a pie shows each share as a percentage that adds up', () => {
    const svg = chartSvg({ kind: 'pie', labels: ['a', 'b'], values: [1, 3] });
    expect(svg).toContain('(25%)');
    expect(svg).toContain('(75%)');
  });

  test('text from the data can never become markup', () => {
    const evil = '<script>alert(1)</script>" onload="x';
    const svg = chartSvg({ kind: 'bar', title: evil, labels: [evil, 'b'], values: [1, 2] });
    expect(svg).not.toContain('<script');
    expect(svg).not.toMatch(/onload="/);
    const r = sanitizeSvg(svg);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.svg).not.toContain('<script');
    expect(esc(`a&b<c>"d'`)).toBe('a&amp;b&lt;c&gt;&quot;d&apos;');
  });
});

describe('chart.save and diagram.save', () => {
  test('saves a chart to the .svg path given', async () => {
    const p = platform();
    const r = await skill(p, 'chart.save').run({ kind: 'bar', labels: 'Jan, Feb', values: '3, 5', title: 'Sales', path: 'D:\\Out\\sales.svg' }, ctx);
    expect(r.ok).toBe(true);
    expect(p.files.get('D:\\Out\\sales.svg')).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  });

  test('without a path, saves into Pictures\\Atlas Sketches', async () => {
    const p = platform();
    const r = await skill(p, 'diagram.save').run({ steps: 'Plan -> Build -> Ship', title: 'Release' }, ctx);
    expect(r.ok).toBe(true);
    const [path] = [...p.files.keys()];
    expect(path).toMatch(/^C:\\Users\\me\\Pictures\\Atlas Sketches\\release-\d+\.svg$/);
  });

  test('refuses bad data with a reason, and a path that is not .svg', async () => {
    const p = platform();
    expect((await skill(p, 'chart.save').run({ kind: 'bar', labels: 'a, b', values: '1' }, ctx)).error).toMatch(/2 labels but 1 numbers/);
    expect((await skill(p, 'chart.save').run({ kind: 'bar', labels: 'a', values: 'lots' }, ctx)).error).toMatch(/not numbers/);
    expect((await skill(p, 'chart.save').run({ kind: 'bar', labels: 'a', values: '1', path: 'D:\\x.png' }, ctx)).error).toMatch(/\.svg/);
    expect((await skill(p, 'diagram.save').run({ steps: 'only one' }, ctx)).error).toMatch(/at least two/);
    expect(p.files.size).toBe(0);
  });

  test('both write a file, so both ask first', () => {
    for (const s of createChartSkills(platform())) expect(s.risk).toBe('confirm');
  });
});
