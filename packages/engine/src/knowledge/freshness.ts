/**
 * P4 (docs/PLAN-2.10.md) — is the knowledge pack new enough for THIS question?
 *
 * The pack is signed and dated, but it is a snapshot. A question can be about something that happened after it was
 * built: a version the pack has no release notes for ("what's in Atlas 2.10?"), a year after its build, or "what's
 * new" while the running Atlas is itself newer than anything the pack documents. Answering those from the pack as if
 * it were current is the failure this file exists to prevent.
 *
 * Pure rules over the pack's own metadata, no model, no network. The caller decides what to do with the verdict:
 * read the live page when lookups are allowed, otherwise say plainly what the built-in documentation goes up to.
 */

import { compareVersions } from './faq';
import type { Intent } from './intent';
import type { KnowledgeIndex } from './search';
import type { PackInfo } from './types';

export type StaleReason =
  /** The question names a version newer than the pack's newest release notes for that product. */
  | 'asked-version'
  /** The question names a year after the pack was built. */
  | 'asked-year'
  /** A "what's new / which version" question about Atlas while the running Atlas is newer than the pack documents. */
  | 'running-version';

export interface Freshness {
  /** The newest release the pack has notes for, for the product asked about (`2.0.2`), or null if none. */
  packNewest: string | null;
  /** The version the question names, as `major.minor.patch`, or null. */
  asked: string | null;
  /** Null when the pack is new enough for the question. */
  stale: StaleReason | null;
}

/** "2.10", "v2.0.5", "2.0.5.1" -> "2.10.0" / "2.0.5" / "2.0.5". Only a version that follows a product name or "version"/"v". */
export function askedVersion(text: string): string | null {
  // Three parts is a version wherever it stands; two parts ("2.10") only after a product name or "version"/"v",
  // so "2.5 GB" or "1.5 seconds" is never read as one.
  const full = /\bv?(\d{1,3})\.(\d{1,3})\.(\d{1,4})\b/.exec(text);
  if (full) return `${Number(full[1])}.${Number(full[2])}.${Number(full[3])}`;
  const m = /(?:\b(?:atlas|replay(?:[.\s-]?gg)?|nova ?cut|nova|version|release|update)\s+v?|\bv)(\d{1,3})\.(\d{1,3})(?:\.(\d{1,4}))?\b/i.exec(text);
  if (!m) return null;
  return `${Number(m[1])}.${Number(m[2])}.${Number(m[3] ?? 0)}`;
}

/** A four-digit year the question names (2000-2099), or null. */
export function askedYear(text: string): number | null {
  const m = /\b(20\d{2})\b/.exec(text);
  return m ? Number(m[1]) : null;
}

/** The highest `x.y.z` among a product's "… release notes" chunks. */
export function newestDocumentedRelease(index: KnowledgeIndex, product: string): string | null {
  let best: string | null = null;
  for (const c of index.findByTitle(/release notes/i, product)) {
    const v = /(\d+\.\d+\.\d+)/.exec(c.title)?.[1];
    if (v && (best === null || compareVersions(v, best) > 0)) best = v;
  }
  return best;
}

const VERSION_QUESTION = /\b(?:new|changed|release|version|latest|newest|changelog|notes|update)\b/;

export function freshnessOf(intent: Intent, index: KnowledgeIndex, pack: PackInfo, runningVersion: string): Freshness {
  const product = intent.product;
  const packNewest = product ? newestDocumentedRelease(index, product) : null;
  const asked = askedVersion(intent.text);
  // Only a product the pack keeps release notes for can be judged by version: for anything else "no notes" is not "old".
  if (asked && packNewest && compareVersions(asked, packNewest) > 0) return { packNewest, asked, stale: 'asked-version' };
  const builtYear = new Date(pack.builtAt).getUTCFullYear();
  const year = askedYear(intent.text);
  if (year !== null && Number.isFinite(builtYear) && year > builtYear) return { packNewest, asked, stale: 'asked-year' };
  if (
    product === 'atlas' &&
    !asked &&
    packNewest &&
    (intent.current || intent.aspect === 'version' || VERSION_QUESTION.test(intent.text)) &&
    compareVersions(runningVersion, packNewest) > 0
  ) {
    return { packNewest, asked, stale: 'running-version' };
  }
  return { packNewest, asked, stale: null };
}

const PRODUCT_LABEL: Record<string, string> = {
  atlas: 'Atlas',
  'replay-gg': 'Replay.GG',
  'nova-cut': 'Nova Cut',
  nova: 'Nova',
};

export function productLabel(product: string | null): string {
  if (!product) return 'it';
  return PRODUCT_LABEL[product] ?? product.split('-').map((w) => `${w.charAt(0).toUpperCase()}${w.slice(1)}`).join(' ');
}

function monthYear(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * What the built-in documentation can and cannot say, when it is older than the question and nothing live answered.
 * Built here from metadata, so it never claims more than the pack holds. `why` says why no live page was used.
 */
export function packTooOldLine(f: Freshness, product: string | null, pack: PackInfo, runningVersion: string, why: 'off' | 'failed' | 'none'): string {
  const name = productLabel(product);
  const upTo = f.packNewest ? `goes up to ${name} ${f.packNewest}` : `was built ${monthYear(pack.builtAt)}`;
  const what =
    f.stale === 'asked-version' && f.asked
      ? `doesn't cover ${name} ${shortVersion(f.asked)} yet`
      : f.stale === 'running-version'
        ? `is older than the Atlas you are running (${runningVersion})`
        : `was built ${monthYear(pack.builtAt)}, before the time you are asking about`;
  const tail =
    why === 'off'
      ? ' Live lookups are off, so I have not checked the current page.'
      : why === 'failed'
        ? ' I could not read the live page just now.'
        : '';
  // "goes up to X and doesn't cover Y" / "goes up to X and is older than…"; for the year case the build date is already said.
  const head = f.stale === 'asked-year' ? `My built-in documentation ${what}.` : `My built-in documentation ${upTo} and ${what}.`;
  return `${head}${tail}`;
}

/** "2.10.0" -> "2.10"; "2.0.5" stays. */
export function shortVersion(v: string): string {
  return v.endsWith('.0') && v.split('.').length === 3 && !/^\d+\.0\.0$/.test(v) ? v.slice(0, -2) : v;
}

/**
 * When a live release page and the pack (or the running app) disagree about the newest version: one plain line, or
 * empty when they agree. `liveVersion` comes from the page's title.
 */
export function disagreementLine(liveVersion: string | null, f: Freshness, product: string | null, runningVersion: string): string {
  if (!liveVersion) return '';
  const name = productLabel(product);
  const parts: string[] = [];
  if (f.packNewest && compareVersions(liveVersion, f.packNewest) > 0) {
    parts.push(`This is newer than my built-in documentation, which goes up to ${name} ${f.packNewest}.`);
  }
  if (product === 'atlas' && compareVersions(runningVersion, liveVersion) > 0) {
    parts.push(`You are running ${runningVersion}, which is newer than the latest published release.`);
  }
  if (f.asked && compareVersions(f.asked, liveVersion) > 0) {
    parts.push(`${name} ${shortVersion(f.asked)} is not on the release page yet; the newest published release is ${liveVersion}.`);
  }
  return parts.join(' ');
}

/** `x.y.z` from a release title such as "Atlas 2.0.3 (v2.0.3)", or null. */
export function versionInTitle(title: string): string | null {
  return /(\d+\.\d+\.\d+)/.exec(title)?.[1] ?? null;
}
