/**
 * The words on the "Keeping in mind" panel (2.10 short-term memory, M5): what Atlas is holding about THIS conversation,
 * so the person can see it and clear it. Pure, so it is tested without a DOM. It shows Atlas's own record (paths it
 * touched, what happened to each, decisions, what is not done) and never file contents.
 */

/** The shape `Engine.shortTermMemory()` returns; only the fields shown here. */
export interface InMindSnapshot {
  request: number;
  turns: Array<{ role: 'user' | 'assistant'; request: number }>;
  objects: Array<{
    kind: string;
    ref: string;
    how: string;
    ok: boolean;
    exists?: boolean;
    verified?: boolean;
  }>;
  decisions: string[];
  open: string[];
}

export interface InMindRow {
  /** "Created", "Moved here", "Tried to delete — didn't work". */
  what: string;
  /** The full path, for the tooltip. */
  ref: string;
  /** The last part of the path, for the line. */
  name: string;
  /** "there now", "no longer there", "checked", or empty. */
  state: string;
}

export interface InMindView {
  empty: boolean;
  rows: InMindRow[];
  decisions: string[];
  open: string[];
  /** "Plus the last 3 things you asked." or empty. */
  turnsNote: string;
}

const WHAT: Record<string, string> = {
  created: 'Created',
  changed: 'Changed',
  read: 'Read',
  listed: 'Looked at',
  'moved-from': 'Moved away',
  'moved-to': 'Moved here',
  'copied-to': 'Copied here',
  'renamed-from': 'Renamed from',
  'renamed-to': 'Renamed to',
  deleted: 'Deleted',
  opened: 'Opened',
};

const VERB: Record<string, string> = {
  created: 'create',
  changed: 'change',
  read: 'read',
  listed: 'look at',
  'moved-from': 'move',
  'moved-to': 'move',
  'copied-to': 'copy',
  'renamed-from': 'rename',
  'renamed-to': 'rename',
  deleted: 'delete',
  opened: 'open',
};

const nameOf = (ref: string) =>
  ref.slice(Math.max(ref.lastIndexOf('\\'), ref.lastIndexOf('/')) + 1) || ref;

export function inMindView(s: InMindSnapshot): InMindView {
  const rows = s.objects
    .filter((o) => o.how !== 'used' && WHAT[o.how])
    .slice(0, 12)
    .map((o) => ({
      what: o.ok ? WHAT[o.how]! : `Tried to ${VERB[o.how] ?? 'use'} — didn't work`,
      ref: o.ref,
      name: nameOf(o.ref),
      state: !o.ok
        ? ''
        : o.verified
          ? 'checked'
          : o.exists === true
            ? 'there now'
            : o.exists === false
              ? 'no longer there'
              : '',
    }));
  const asked = s.turns.filter((t) => t.role === 'user').length;
  const turnsNote = asked
    ? `Plus the last ${asked} thing${asked === 1 ? '' : 's'} you asked, so a follow-up makes sense.`
    : '';
  return {
    empty: !rows.length && !s.decisions.length && !s.open.length && !asked,
    rows,
    decisions: s.decisions.map((d) => `You ${d}`),
    open: s.open,
    turnsNote,
  };
}
