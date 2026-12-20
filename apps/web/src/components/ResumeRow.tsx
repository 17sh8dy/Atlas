/**
 * A quiet row above the composer when an agent task stopped part-way (2.10 Phase 3). Resume asks first (the engine's
 * own card); Dismiss forgets the stored record. Hidden while Atlas is busy, so it never competes with a card.
 */
import { Button, Icons } from '@atlas/ui';
import { resumeRowText, type InterruptedRun } from './resume-row';

interface Props {
  run: InterruptedRun;
  onResume(): void;
  onDismiss(): void;
}

export function ResumeRow({ run, onResume, onDismiss }: Props) {
  const { title, detail } = resumeRowText(run, Date.now());
  return (
    <div
      role="status"
      aria-label="An unfinished task can be picked up"
      className="border-border bg-surface/60 mx-4 mb-2 flex items-center gap-3 rounded-xl border px-3 py-2"
    >
      <Icons.Pause className="text-foreground-subtle h-4 w-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-foreground truncate text-sm" title={run.goal}>
          {title}
        </p>
        <p className="text-foreground-subtle truncate text-xs">{detail}</p>
      </div>
      <Button size="sm" onClick={onResume}>
        <Icons.Play className="mr-1 h-3.5 w-3.5" aria-hidden />
        Resume
      </Button>
      <Button size="sm" variant="ghost" onClick={onDismiss} aria-label="Forget this unfinished task">
        <Icons.X className="h-3.5 w-3.5" aria-hidden />
      </Button>
    </div>
  );
}
