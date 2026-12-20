/**
 * Command output for the model and the person, bounded. Compilers and test runners print the cause
 * of a failure LAST (the summary, the failing assertion, the final error), so a long output keeps its
 * first lines for context and its last lines for the verdict, and says how many lines were left out.
 */
export function previewOutput(text: string, lines = 40, opts: { keepBlank?: boolean } = {}): string {
  let all = text.split(/\r?\n/);
  if (opts.keepBlank) while (all.length && !all[all.length - 1]!.trim()) all.pop();
  else all = all.filter((l) => l.trim().length > 0);
  if (all.length <= lines) return all.join('\n');
  const head = Math.max(1, Math.floor(lines / 3));
  const tail = lines - head;
  const omitted = all.length - lines;
  return [...all.slice(0, head), `… ${omitted} line${omitted === 1 ? '' : 's'} left out of the middle …`, ...all.slice(all.length - tail)].join('\n');
}
