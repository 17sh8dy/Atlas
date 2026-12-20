/**
 * `chart.save` and `diagram.save` (2.10, P5): a chart or a flow diagram drawn by code from the data given, saved as an
 * .svg. The caller supplies labels and numbers (or steps), never markup, so the picture cannot misstate the numbers.
 * The SVG is built in `general/chart.ts`, then passes `sanitizeSvg` like any drawing, then is written with the same
 * rules as `sketch.save` (a given .svg path, or Pictures\Atlas Sketches). It writes a file, so it asks first.
 */

import type { Platform, Skill } from '@atlas/core';
import { chartSvg, checkChart, flowSvg, parseValues, splitList, type ChartKind } from '../general/chart';
import { sanitizeSvg } from '../general/sketch';
import { saveSvgFile } from './sketch-skills';

const PATH_PARAM = {
  type: 'string',
  required: false,
  description: 'a full path ending in .svg, to save it there instead of in the Atlas Sketches folder',
} as const;

export function createChartSkills(platform: Platform): Skill[] {
  return [
    {
      id: 'chart.save',
      label: 'Save a chart',
      icon: '📊',
      domain: 'files',
      description:
        'Draw a bar, line or pie chart from labels and numbers you give, and save it as an .svg file. Atlas draws it exactly from the numbers; give the data, not a picture.',
      needs: ['fs'],
      risk: 'confirm',
      params: {
        kind: { type: 'string', required: true, enum: ['bar', 'line', 'pie'], description: 'bar, line or pie' },
        labels: { type: 'string', required: true, description: 'the names, in order, separated by commas (e.g. "Jan, Feb, Mar")' },
        values: { type: 'string', required: true, description: 'the numbers, in the same order, separated by commas (e.g. "3, 5, 12")' },
        title: { type: 'string', required: false, description: 'a title shown above the chart' },
        path: PATH_PARAM,
      },
      async run(args) {
        const labels = splitList(String(args.labels ?? ''));
        const values = parseValues(String(args.values ?? ''));
        if (!values) return { ok: false, error: 'Some of the values are not numbers. Give plain numbers separated by commas, like "3, 5, 12".' };
        const data = { kind: String(args.kind ?? 'bar') as ChartKind, labels, values, ...(args.title ? { title: String(args.title) } : {}) };
        const check = checkChart(data);
        if (!check.ok) return { ok: false, error: `I can't draw that chart: ${check.reason}.` };
        const safe = sanitizeSvg(chartSvg(data));
        if (!safe.ok) return { ok: false, error: `The chart could not be drawn safely (${safe.reason}).` };
        return saveSvgFile(platform, safe.svg, String(args.title ?? `${data.kind} chart`), typeof args.path === 'string' ? args.path : '');
      },
    },
    {
      id: 'diagram.save',
      label: 'Save a flow diagram',
      icon: '🔀',
      domain: 'files',
      description: 'Draw a simple flow diagram (boxes joined by arrows, in order) from a list of steps, and save it as an .svg file.',
      needs: ['fs'],
      risk: 'confirm',
      params: {
        steps: { type: 'string', required: true, description: 'the steps in order, separated by commas or " | " (e.g. "Plan | Build | Test | Ship")' },
        title: { type: 'string', required: false, description: 'a title shown above the diagram' },
        path: PATH_PARAM,
      },
      async run(args) {
        const raw = String(args.steps ?? '').replace(/\s*(?:->|→|=>)\s*/g, '|');
        const steps = splitList(raw);
        if (steps.length < 2) return { ok: false, error: 'A flow needs at least two steps.' };
        if (steps.length > 12) return { ok: false, error: 'That is more than 12 steps for one diagram; split it in two.' };
        const safe = sanitizeSvg(flowSvg(steps, args.title ? String(args.title) : undefined));
        if (!safe.ok) return { ok: false, error: `The diagram could not be drawn safely (${safe.reason}).` };
        return saveSvgFile(platform, safe.svg, String(args.title ?? 'flow diagram'), typeof args.path === 'string' ? args.path : '');
      },
    },
  ];
}
