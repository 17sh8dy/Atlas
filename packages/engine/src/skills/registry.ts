/**
 * The skill registry — Atlas's vocabulary of action, and the only door to it.
 *
 * Every capability the assistant has is registered here, and `invoke()` is the
 * single path by which any of them runs. That is what makes the safety model
 * checkable rather than aspirational: argument validation, capability gating,
 * unknown-skill rejection and the content policy all live in one function, so
 * there is no second route that skips them — including for plans a language
 * model wrote.
 */

import type {
  Skill,
  SkillArgs,
  SkillArgValue,
  SkillContext,
  SkillResult,
  CapabilityName,
} from '@atlas/core';
import { InputBlockedError } from '@atlas/core';
import { refusalFor, screenSkillCall } from '../safety/content-policy';
import { scoreSkills } from './router';
import { VERIFY_DECLARATIONS } from '../verify/declarations';

export interface RegistryOptions {
  /**
   * What the host machine can currently do. Skills needing something absent
   * are hidden rather than disabled — see `available()`.
   */
  capabilities?: () => readonly CapabilityName[];
}

/** Skills whose results carry text that did not come from the person. */
const OUTSIDE_TEXT = /^(?:research\.|web\.|files\.(?:read|search|summari)|code\.|docs\.|screen\.|uia\.|ui\.|clipboard\.|terminal\.read|git\.)/;
/** A command that prints what is inside something. */
const PRINTS_CONTENT = /\b(?:get-content|gc|type|cat|select-string|findstr|more|import-csv|get-clipboard|get-winevent|get-eventlog)\b/i;

function readsOutsideContent(id: string, args: SkillArgs): boolean {
  if (OUTSIDE_TEXT.test(id)) return true;
  if (id !== 'shell.full' && id !== 'powershell.run') return false;
  return PRINTS_CONTENT.test(String(args.command ?? args.script ?? ''));
}

export class SkillRegistry {
  private readonly skills = new Map<string, Skill>();
  private readonly capabilitiesOf: () => readonly CapabilityName[];

  constructor(options: RegistryOptions = {}) {
    this.capabilitiesOf = options.capabilities ?? (() => []);
  }

  register(skill: Skill): void {
    if (!skill?.id || typeof skill.run !== 'function') {
      throw new Error(`Malformed skill: ${String(skill?.id ?? '(no id)')}`);
    }
    // A read-back declared in the one table (`verify/declarations.ts`) attaches here, unless the
    // skill brought its own. Registering is the single point every skill passes through.
    if (!skill.verify && Object.prototype.hasOwnProperty.call(VERIFY_DECLARATIONS, skill.id)) {
      skill.verify = VERIFY_DECLARATIONS[skill.id];
    }
    this.skills.set(skill.id, skill);
  }

  registerMany(skills: readonly Skill[]): void {
    for (const s of skills) this.register(s);
  }

  get(id: string): Skill | null {
    return this.skills.get(id) ?? null;
  }

  all(): Skill[] {
    return [...this.skills.values()];
  }

  private requestCount = 0;
  private outsideReadAt = Number.NEGATIVE_INFINITY;

  /** A new request from the person (see `readOutsideContentRecently`). */
  beginRequest(): void {
    this.requestCount += 1;
  }

  /**
   * Has this request, or the one before it, read text Atlas did not get from the person: a web page, a
   * search result, a file, the screen, the clipboard, a command's output about a file? Such text can carry
   * instructions, so full access asks before acting on a model that has just read it.
   */
  readOutsideContentRecently(): boolean {
    return this.outsideReadAt >= this.requestCount - 1;
  }

  /** Outside text reached the model by a route that is not a skill (an attached file, say). */
  noteOutsideContent(): void {
    this.outsideReadAt = this.requestCount;
  }

  /** Registered and usable right now. */
  isAvailableId(id: string): boolean {
    const skill = this.skills.get(id);
    return skill !== undefined && this.isAvailable(skill);
  }

  /** True when every capability this skill declares is present. */
  isAvailable(skill: Skill): boolean {
    if (!skill.needs?.length) return true;
    const have = this.capabilitiesOf();
    return skill.needs.every((n) => have.includes(n as CapabilityName));
  }

  /**
   * The skills that can actually run right now.
   *
   * The planner only ever sees this list. A skill whose capability is missing
   * is invisible, not merely disabled — so it cannot be proposed, cannot be
   * chosen, and never has to fail with an apology. Impossibility is handled
   * before planning rather than after.
   */
  available(): Skill[] {
    return this.all().filter((s) => this.isAvailable(s));
  }

  byDomain(): Map<string, Skill[]> {
    const out = new Map<string, Skill[]>();
    for (const s of this.available()) {
      const list = out.get(s.domain) ?? [];
      list.push(s);
      out.set(s.domain, list);
    }
    return out;
  }

  /**
   * Check a call without running it.
   *
   * Returns coerced arguments, because a plan from a language model arrives as
   * JSON where `"true"` and `"12"` are strings. Coercing here — against the
   * declared type — means individual skills never each reimplement it, and
   * never disagree about what counts as true.
   */
  validate(
    id: string,
    args: SkillArgs,
  ): { ok: true; args: SkillArgs } | { ok: false; error: string } {
    const skill = this.get(id);
    if (!skill) return { ok: false, error: `Unknown action “${id}”.` };
    if (!this.isAvailable(skill)) {
      const missing = (skill.needs ?? []).filter(
        (n) => !this.capabilitiesOf().includes(n as CapabilityName),
      );
      return {
        ok: false,
        error: missing.includes('full-access')
          ? 'Full access is off. You can turn it on in Settings, under General.'
          : `${skill.label} isn't available here (needs ${missing.join(', ')}).`,
      };
    }

    const spec = skill.params ?? {};
    const out: SkillArgs = {};

    for (const [name, param] of Object.entries(spec)) {
      const raw = args[name];

      if (raw === undefined || raw === null || raw === '') {
        if (param.default !== undefined) {
          out[name] = param.default;
          continue;
        }
        if (param.required) return { ok: false, error: `${skill.label} needs “${name}”.` };
        continue;
      }

      const coerced = coerce(raw, param.type);
      if (coerced === undefined) {
        return { ok: false, error: `“${String(raw)}” isn't a valid ${param.type} for “${name}”.` };
      }
      if (param.enum && !param.enum.includes(String(coerced))) {
        return { ok: false, error: `“${name}” must be one of: ${param.enum.join(', ')}.` };
      }
      out[name] = coerced;
    }

    // Arguments the skill never declared are dropped rather than passed
    // through. A model that invents a parameter should not have it reach a
    // skill that might, one day, start reading it.
    return { ok: true, args: out };
  }

  /** Validate, then run. The only way a skill executes. */
  async invoke(id: string, args: SkillArgs, ctx: SkillContext): Promise<SkillResult> {
    const check = this.validate(id, args);
    if (!check.ok) return { ok: false, error: check.error };

    const skill = this.get(id);
    if (!skill) return { ok: false, error: `Unknown action “${id}”.` };

    // Content policy, checked last and therefore unskippable. The engine and
    // the executor screen earlier and phrase the refusal better, but they are
    // both bypassable by a caller that reaches for the registry directly —
    // which is exactly what conversation's own web search does. This is the
    // one that holds for every caller, including ones not written yet.
    const screened = screenSkillCall(skill, check.args);
    if (!screened.allowed) return { ok: false, error: refusalFor(screened.reason) };

    // The skill's own veto, for calls that should not happen at any risk
    // tier. Checked here as well as in the executor for the same reason the
    // content policy is: this is the door every caller goes through, and the
    // executor is not.
    const refusal = skill.guard?.(check.args) ?? null;
    if (refusal) return { ok: false, error: refusal };

    try {
      const result = await skill.run(check.args, ctx);
      if (readsOutsideContent(id, check.args)) this.noteOutsideContent();
      return result;
    } catch (err) {
      // Input the native side refused (a Windows permission screen, a window
      // above Atlas, something unidentifiable). It is a refusal, not a crash,
      // and the reason is the whole message.
      if (err instanceof InputBlockedError) {
        return { ok: false, error: err.message, data: { input: 'blocked', code: err.code } };
      }
      // A crashing skill must not take the conversation down with it.
      const detail = err instanceof Error ? err.message : String(err);
      return { ok: false, error: `${skill.label} hit an error: ${detail}` };
    }
  }

  /**
   * The catalog handed to a language model when it is asked to plan.
   *
   * Only available skills, and only what a chooser needs: the id it must name,
   * what the thing does, and the arguments it takes. Deliberately compact — a
   * catalog that grows without bound eventually crowds out the conversation it
   * was meant to serve.
   */
  catalog(request?: string): string {
    const render = (groups: Map<string, Skill[]>): string => {
      const lines: string[] = [];
      for (const [domain, skills] of groups) {
        lines.push(`# ${domain}`);
        for (const s of skills) lines.push(catalogLine(s));
      }
      return lines.join('\n');
    };

    const all = this.byDomain();
    const full = render(all);
    // No request, or everything fits: the whole catalog, as before.
    if (!request || full.length <= CATALOG_BUDGET_CHARS) return full;

    // Too big to send whole. Keep the skills most relevant to THIS request, up to a fixed size.
    // The size is a constant, never a property of the connected model: whichever model is in use
    // sees the same tools for the same request, and a small context window can no longer silently
    // cut the list off partway through (which is what an unsized prompt does).
    const available = this.available();
    const scores = scoreSkills(available, request);
    const ranked = available
      .map((skill, order) => ({ skill, order, score: scores[order]! }))
      .sort((a, b) => b.score - a.score || a.order - b.order);

    const keep = new Set<string>();
    let size = 0;
    for (const { skill, score } of ranked) {
      const cost = catalogLine(skill).length + 1;
      if (size + cost > CATALOG_BUDGET_CHARS) break;
      // Everything that matched, then fill to a floor with the rest in registration order, so a
      // request that shares no words with any description still gets a usable list.
      if (score === 0 && keep.size >= CATALOG_MIN_SKILLS) break;
      keep.add(skill.id);
      size += cost;
    }

    const trimmed = new Map<string, Skill[]>();
    for (const [domain, skills] of all) {
      const kept = skills.filter((s) => keep.has(s.id));
      if (kept.length) trimmed.set(domain, kept);
    }
    return render(trimmed);
  }
}

/**
 * The largest catalog a planner prompt carries, in characters (about 6k tokens). Fixed on purpose:
 * it must not depend on which model is connected. See `catalog()`.
 */
export const CATALOG_BUDGET_CHARS = 24_000;
/** A trimmed catalog is padded with unmatched skills up to at least this many. */
const CATALOG_MIN_SKILLS = 40;

function catalogLine(s: Skill): string {
  const params = Object.entries(s.params ?? {})
    .map(([n, p]) => `${n}${p.required ? '' : '?'}:${p.type}`)
    .join(', ');
  return `${s.id}(${params}) — ${s.description}`;
}

function coerce(
  value: SkillArgValue,
  type: 'string' | 'number' | 'boolean',
): SkillArgValue | undefined {
  if (type === 'string') return String(value);

  if (type === 'number') {
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    return Number.isFinite(n) ? n : undefined;
  }

  if (typeof value === 'boolean') return value;
  const t = String(value).trim().toLowerCase();
  if (['true', 'yes', 'on', '1', 'enable', 'enabled'].includes(t)) return true;
  if (['false', 'no', 'off', '0', 'disable', 'disabled'].includes(t)) return false;
  return undefined;
}
