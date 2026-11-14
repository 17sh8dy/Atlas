# chart.save / diagram.save — UNWIRED DRAFT (2026-11-07)

Not part of the build (this folder is not compiled or tested). Drafted for P5 "charts/diagrams as SVG with no heavy
dependency": the caller gives labels and numbers (or steps), code does the geometry, the result passes `sanitizeSvg`.
To adopt: copy `chart.ts` to `packages/engine/src/general/`, `chart-skills.ts` to `src/skills/`, the test to `test/`;
export `saveSvgFile(platform, svg, name, path)` from `sketch-skills.ts` (refactor of `sketch.save`'s save logic, which
`chart-skills.ts` imports and which does not exist yet); register `createChartSkills` next to `createSketchSkills` in
`apps/web/src/atlas/useAtlas.ts` and `test/helpers/every-skill.ts`; add the ids to the baseline
(`UPDATE_BASELINE=1`). The draft test has never been run. Needs Brandon's go (new skills).
