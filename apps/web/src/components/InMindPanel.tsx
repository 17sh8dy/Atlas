/**
 * "Keeping in mind" (2.10 short-term memory, M5): a small panel, opened from the top bar, listing what Atlas is holding
 * about this conversation, with Forget. Read when opened and after every reply, so it is never stale. Forgetting only
 * clears Atlas's notes about the conversation; it never touches a file.
 */
import { Button, Icons } from '@atlas/ui';
import { inMindView, type InMindSnapshot } from './in-mind';

interface Props {
  snapshot: InMindSnapshot;
  onForget(): void;
  onClose(): void;
}

export function InMindPanel({ snapshot, onForget, onClose }: Props) {
  const view = inMindView(snapshot);
  return (
    <div
      role="dialog"
      aria-label="What Atlas is keeping in mind"
      className="border-border bg-surface fixed right-4 top-12 z-30 w-[min(22rem,calc(100vw-2rem))] rounded-xl border p-3 shadow-lg"
    >
      <div className="mb-2 flex items-center gap-2">
        <Icons.Brain className="text-foreground-subtle h-4 w-4" aria-hidden />
        <p className="text-foreground flex-1 text-sm font-medium">Keeping in mind</p>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close">
          <Icons.X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      {view.empty ? (
        <p className="text-foreground-subtle text-xs">
          Nothing right now. Atlas only keeps track of the current conversation, for 30 minutes
          after the last message.
        </p>
      ) : (
        <>
          {view.rows.length > 0 && (
            <ul className="mb-2 space-y-1">
              {view.rows.map((row) => (
                <li
                  key={`${row.what}:${row.ref}`}
                  className="flex items-baseline gap-2 text-xs"
                  title={row.ref}
                >
                  <span className="text-foreground-subtle shrink-0">{row.what}</span>
                  <span className="text-foreground min-w-0 flex-1 truncate">{row.name}</span>
                  {row.state && (
                    <span className="text-foreground-subtle shrink-0">{row.state}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {view.decisions.length > 0 && (
            <ul className="mb-2 space-y-1">
              {view.decisions.map((d) => (
                <li key={d} className="text-foreground-subtle text-xs">
                  {d}
                </li>
              ))}
            </ul>
          )}
          {view.open.length > 0 && (
            <div className="mb-2">
              <p className="text-foreground text-xs font-medium">Not done yet</p>
              <ul className="space-y-1">
                {view.open.map((o) => (
                  <li key={o} className="text-foreground-subtle truncate text-xs" title={o}>
                    {o}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {view.turnsNote && (
            <p className="text-foreground-subtle mb-2 text-xs">{view.turnsNote}</p>
          )}
          <div className="flex items-center justify-between gap-2">
            <p className="text-foreground-subtle text-[11px]">Never saved to disk.</p>
            <Button size="sm" variant="ghost" onClick={onForget}>
              <Icons.Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden />
              Forget
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
