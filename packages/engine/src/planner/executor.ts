/**
 * The executor — runs a plan, and is where the safety model actually bites.
 *
 * Four rules, each learned from the way this goes wrong otherwise:
 *
 *  1. A `confirm` step stops and asks. One approval covers one step, never the
 *     session — "yes" to opening a file is not standing consent to open files.
 *     `planFirst` is the one deliberate exception: there, one approval can
 *     cover every step of a plan the user was just shown in full — still
 *     bounded and still explicit, just scoped to the plan rather than the
 *     step. See "Execution mode" below.
 *  2. A failed step aborts the rest by default. In a two-step plan whose first
 *     step didn't find the file, running the second against nothing is worse
 *     than stopping.
 *  3. A declined step always ends the plan. Carrying on with the remainder
 *     after the user said no is the single most alarming thing an agent can do.
 *  4. A plan the content policy refuses never starts — it is not announced,
 *     not confirmed, and no step of it runs. See `safety/content-policy.ts`.
 *
 * ── Execution mode ───────────────────────────────────────────────────────────
 * `ExecutionMode` (see `@atlas/core`) decides *when* a confirm step's question
 * is put to the user, never *whether* — that is still `Skill.risk` (and, for
 * the rare skill whose consequence depends on which call it was, `riskFor`)
 * alone. `effectiveRisk()` below is the one place that pair is read, so the
 * plan-wide scan, the plan-approval labels and the per-step gate can never
 * disagree about which steps count as consequential.
 *
 * `doItPlus` ("Do It +") also shares it: a confirm step runs without asking unless it is in
 * the always-ask set (`safety/dangerous.ts`: permanent deletes, emptying, installing,
 * pushing, power, ending processes…). Everything that is not a plain question — `guard`,
 * the content policy, `Skill.assess`, previews, the emergency stop — is unchanged.
 *
 * `doIt` and `confirmActions` share the per-step loop: a safe step runs, a
 * confirm step asks right there, immediately before it runs. They differ in
 * exactly one place, `isPreapproved` below: `doIt` lets ordinary file work in
 * an Allowed Folder run without the second question, and `confirmActions`
 * never does — picking it means "every consequential step, separately, and
 * nothing standing in for it." Neither has a bulk approval; that is `planFirst`.
 *
 * `Skill.assess` sits outside the modes altogether: a step that turns out, on
 * inspection, to be consequential (a button that would pay, send or delete)
 * asks in all three, because no mode's approval was given about that button.
 *
 * `planFirst` only changes anything when the plan actually contains a confirm
 * step: it shows every step once, up front, and one approval covers the whole
 * plan — the individual `ctx.confirm` below is then skipped for steps that
 * were already named in it. A plan of only safe steps never shows this card;
 * matching every other mode, harmless things stay silent.
 *
 * ── `isPreapproved` — the one, narrow exception ─────────────────────────────
 * Confirm-risk is otherwise unconditional: every mode above still stops for
 * one. `isPreapproved` exists for exactly one case that isn't "genuinely
 * risky" so much as "already agreed to twice" — a plain file operation whose
 * target is already inside a folder the user explicitly added to Allowed
 * Folders (Settings → General). Adding a folder there is already an explicit,
 * deliberate grant; asking "are you sure?" again for every file inside it is
 * asking the same permission a second time. It only ever softens `doIt` (see
 * the call site below) — `confirmActions` and `planFirst` exist specifically
 * for someone who picked "ask me anyway", and this must never quietly
 * override that choice. It also never changes *whether* a step is refused —
 * `skill.guard` and the registry's own capability/allowed-folder checks still
 * run exactly as before; this only decides whether the question gets asked
 * first.
 *
 * ── The emergency stop ───────────────────────────────────────────────────────
 * A fifth rule, above the other four: once `signal` aborts, nothing further
 * starts. Every wait in `run` — a confirm card, the preapproval lookup, the
 * step itself — goes through `untilHalted`, so the plan unwinds the moment the
 * stop is pressed rather than when whatever it was waiting on finishes. The
 * step in flight is abandoned, not awaited; the native side has already
 * refused or killed anything it was doing. Every step that never ran is
 * reported `skipped` with `halted: true` on the outcome, and nothing is said:
 * the surface shows the halted state itself, and a line of apology after an
 * emergency stop would be Atlas carrying on talking.
 */

import { asksEvenInDoItPlus } from '../safety/dangerous';
import {
  buildClarification,
  explainInText,
  missingRequired,
  resolveAnswer,
  summarizeStep,
  type Resolution,
} from './clarify';
import type {
  ActivityHandle,
  ActivityReporter,
  ActivityState,
  ClarifyNeed,
  ExecutionMode,
  Plan,
  PlanOutcome,
  PlanStep,
  Skill,
  SkillArgs,
  SkillContext,
  SkillRisk,
  StepOutcome,
} from '@atlas/core';
import {
  DEFAULT_EXECUTION_MODE,
  HaltedError,
  classifyFailure,
  summarizeProbes,
  untilHalted,
} from '@atlas/core';
import type { ProbeRunner } from '../verify/probes';
import type { HaltSignal } from '@atlas/core';
import type { SkillRegistry } from '../skills/registry';
import { createPhrasing, type Phrasing } from '../phrasing';
import { refusalFor, screenPlan } from '../safety/content-policy';
import { operationSeal } from '../safety/operation-seal';

/** The native side's refusal for a path outside Allowed Folders. */
const OUTSIDE_FOLDERS = /outside the folders Atlas can touch/i;

export interface ExecutorOptions {
  /** Set false to run every step regardless of failures. */
  stopOnError?: boolean;
  /**
   * Called as each step starts, progresses and ends, for the activity panel.
   *
   * Push rather than a bus emit from in here, so the executor stays ignorant
   * of who is listening — the engine wires this to its own bus, and a test
   * wires it to an array.
   */
  onActivity?(event: ActivityEvent): void;
  /** Defaults to `doIt` — today's behaviour, unchanged for callers who don't pass one. */
  mode?: ExecutionMode;
  /**
   * Downgrades one `confirm`-risk step to running without asking — see this
   * module's own doc comment for the single case this exists for. Consulted
   * only in `doIt` mode, and only for a step whose risk is already `confirm`;
   * absent entirely for a caller that never wants this (every test in this
   * package, notably, which is why every existing assertion about `doIt`
   * asking stays true without touching a single one of them).
   */
  isPreapproved?(skill: Skill, args: SkillArgs): Promise<boolean>;
  /**
   * The person already approved *this exact step* on an earlier card — a watch's
   * continuation, approved when the watch was made, or a setup's plan, approved
   * on its preview. Returning true skips the generic confirmation for that one
   * step, in every execution mode, because the question was already asked and
   * answered about precisely these arguments.
   *
   * Deliberately narrower than it sounds. It never skips a `guard` refusal or the
   * content policy (both run before this is consulted), and it is never consulted
   * for a skill with `preview`: a bulk skill's card shows a list read off the
   * machine at the moment it runs, which an earlier approval cannot have seen.
   */
  approvedStep?(step: PlanStep): boolean;
  /**
   * Reads the machine back after a step that declares `Skill.verify` succeeds. Absent means
   * nothing is read and nothing is ever reported as confirmed. Read-only by construction.
   */
  verify?: ProbeRunner;
  /** The emergency stop. Defaults to `ctx.signal`. */
  signal?: HaltSignal;
}

/**
 * What the executor tells a listener about a step's life.
 *
 * `index` identifies the step within the plan; `childId` is set for something
 * the *skill* reported while running, which nests one level under it.
 */
export interface ActivityEvent {
  index: number;
  /** The plan's total, so a surface can say "2 of 5" from the first event. */
  total: number;
  skill: string;
  label: string;
  detail?: string;
  state: ActivityState;
  at: number;
  /** Present when this is a sub-step a skill reported, not the step itself. */
  childId?: string;
}

let nextChildId = 1;

/**
 * The `ActivityReporter` one step gets.
 *
 * Every sub-step it reports is attributed to that step's index, so a surface
 * can nest without the skill knowing anything about nesting — a skill calls
 * `ctx.activity?.step('Querying DuckDuckGo')` and is done.
 */
/** How many times one step may be asked about before Atlas stops rather than keep asking. */
const MAX_CLARIFY_ROUNDS = 4;

export function reporterFor(
  index: number,
  total: number,
  skill: string,
  emit: (event: ActivityEvent) => void,
): ActivityReporter {
  const send = (childId: string, label: string, detail: string | undefined, state: ActivityState) =>
    emit({ index, total, skill, label, detail, state, at: Date.now(), childId });

  return {
    step(label, detail): ActivityHandle {
      const childId = `c${nextChildId++}`;
      send(childId, label, detail, 'running');
      return {
        update: (next) => send(childId, label, next, 'running'),
        done: (next) => send(childId, label, next, 'done'),
        failed: (next) => send(childId, label, next, 'failed'),
      };
    },
    note(label, detail) {
      send(`c${nextChildId++}`, label, detail, 'done');
    },
  };
}

/**
 * `skill.riskFor?.(args) ?? skill.risk` — the one place that ordering is
 * written down, so every caller below (the plan-wide scan, the plan-approval
 * labels, the per-step gate) agrees with each other by construction rather
 * than by all three remembering the same two-line fallback separately.
 */
function effectiveRisk(skill: Skill | null | undefined, args: SkillArgs): SkillRisk | undefined {
  return skill?.riskFor?.(args) ?? skill?.risk;
}

export class Executor {
  private readonly phrasing: Phrasing;

  constructor(
    private readonly skills: SkillRegistry,
    phrasing: Phrasing = createPhrasing(),
  ) {
    this.phrasing = phrasing;
  }

  /**
   * Fill in whatever the plan leaves open, before any of it runs.
   *
   * Walks the steps in order and, for each that cannot go ahead as written,
   * asks. The answer completes the step in place (or adds a copy of it for each
   * extra value, or drops just that step, or ends the whole plan). Nothing here
   * executes anything: it only decides what the plan *is*.
   *
   * A step still unresolved after `MAX_CLARIFY_ROUNDS` questions ends the plan
   * rather than running on a guess. `changed` says whether the plan is no longer
   * the one that was handed in, so the caller knows to screen it again.
   */
  private async settleAmbiguity(
    original: readonly PlanStep[],
    ctx: SkillContext,
    wait: <T>(work: Promise<T>) => Promise<T>,
  ): Promise<{ steps: PlanStep[]; cancelled: boolean; changed: boolean }> {
    const steps = [...original];
    let changed = false;

    for (let index = 0; index < steps.length;) {
      let step = steps[index]!;
      const skill = this.skills.get(step.skill);
      if (!skill) {
        // An unknown action is reported by the run itself, in its own words.
        index += 1;
        continue;
      }

      let dropped = false;
      for (let round = 0; round < MAX_CLARIFY_ROUNDS; round += 1) {
        const need = skill.clarify?.(step.args) ?? missingRequired(skill, step.args);
        if (!need) break;

        const resolution = await wait(this.askAbout(need, steps, index, ctx));
        if (resolution.action === 'retry') {
          // The answer could not be used as it stands. Say what is wanted and
          // ask again; the round is spent, so this cannot go on forever.
          ctx.say(resolution.hint);
          continue;
        }
        if (resolution.action === 'skip') {
          // Leave just this part out; the rest of the plan carries on.
          steps.splice(index, 1);
          dropped = true;
          changed = true;
          break;
        }
        if (resolution.action === 'cancel') {
          ctx.say(
            resolution.because === 'other'
              ? 'Okay — tell me what you’d like instead.'
              : this.phrasing.declined(),
          );
          return { steps: [], cancelled: true, changed: true };
        }

        // The gap is filled. One value completes this step; several complete it
        // and add a copy of it for each of the others, straight after.
        const [first, ...rest] = resolution.values as [string, ...string[]];
        step = { ...step, args: { ...step.args, [need.param]: first } };
        steps[index] = step;
        if (rest.length) {
          steps.splice(
            index + 1,
            0,
            ...rest.map((value) => ({ ...step, args: { ...step.args, [need.param]: value } })),
          );
        }
        changed = true;
      }
      if (dropped) continue; // `index` now points at what was the next step

      // Still open after every round: stop here rather than run on a guess.
      if (skill.clarify?.(step.args) ?? missingRequired(skill, step.args)) {
        ctx.say(this.phrasing.declined());
        return { steps: [], cancelled: true, changed: true };
      }
      index += 1;
    }
    return { steps, cancelled: false, changed };
  }

  /**
   * Put the question to the person and turn the reply into what to do.
   *
   * A surface that cannot ask (`ctx.clarify` unset — a test, a voice-only
   * build) gets the question in words and the plan stops. It never continues
   * on a guess: the whole point of asking is that going ahead would have been
   * one.
   */
  private async askAbout(
    need: ClarifyNeed,
    steps: readonly PlanStep[],
    index: number,
    ctx: SkillContext,
  ): Promise<Resolution> {
    const earlier = steps
      .slice(0, index)
      .map((s) => summarizeStep(this.skills.get(s.skill), s.args));
    const question = buildClarification(need, earlier);
    if (!ctx.clarify) {
      ctx.say(explainInText(question));
      return { action: 'cancel', because: 'cancelled' };
    }
    return resolveAnswer(need, await ctx.clarify(question));
  }

  async run(plan: Plan, ctx: SkillContext, options: ExecutorOptions = {}): Promise<PlanOutcome> {
    const signal = options.signal ?? ctx.signal;
    const outcomes: StepOutcome[] = [];
    try {
      return withFailureKinds(await this.runSteps(plan, { ...ctx, signal }, options, signal, outcomes));
    } catch (err) {
      if (!(err instanceof HaltedError)) throw err;
      return withFailureKinds({
        ok: false,
        ran: outcomes.filter((o) => o.ok).length,
        outcomes: [
          ...outcomes,
          ...plan.steps
            .slice(outcomes.length)
            .map((s) => ({ skill: s.skill, ok: false, skipped: true, error: 'Halted.' })),
        ],
        aborted: true,
        halted: true,
      });
    }
  }

  private async runSteps(
    plan: Plan,
    ctx: SkillContext,
    options: ExecutorOptions,
    signal: HaltSignal | undefined,
    outcomes: StepOutcome[],
  ): Promise<PlanOutcome> {
    const stopOnError = options.stopOnError !== false;
    const mode = options.mode ?? DEFAULT_EXECUTION_MODE;
    const wait = <T>(work: Promise<T>) => untilHalted(work, signal);
    if (signal?.aborted) throw new HaltedError();

    if (!plan.steps.length) {
      return { ok: false, ran: 0, outcomes, aborted: false };
    }

    // Content policy, before anything is said or shown. The registry would
    // refuse these arguments anyway, but only once the step was already
    // running — by which point the plan has announced itself and, for a
    // `confirm` skill, put a card on screen offering to do the thing. A plan
    // is refused whole, matching rule 3 above: nothing after a refusal runs.
    const screened = screenPlan(plan.steps, (id) => this.skills.get(id));
    if (!screened.allowed) {
      ctx.say(refusalFor(screened.reason));
      return {
        ok: false,
        ran: 0,
        outcomes: plan.steps.map((s) => ({
          skill: s.skill,
          ok: false,
          skipped: true,
          error: 'Refused.',
        })),
        aborted: true,
      };
    }

    // Asking instead of guessing — BEFORE anything runs.
    //
    // The point of a question is to learn what the person wants, so it comes
    // first: no step of the plan has run, been announced or been put to anyone
    // for approval while a gap is still open. ("Open Steam and open a game"
    // must not open Steam and only then ask which game — by then the request is
    // half done on a guess.) Once every gap is filled the settled plan is what
    // gets screened, approved and run, so Plan First's approval card describes
    // the plan that will actually happen, and a step completed by an answer is
    // gated exactly like any other.
    const settled = await this.settleAmbiguity(plan.steps, ctx, wait);
    if (settled.cancelled || settled.steps.length === 0) {
      if (!settled.cancelled) ctx.say(this.phrasing.declined());
      return {
        ok: false,
        ran: 0,
        outcomes: plan.steps.map((s) => ({
          skill: s.skill,
          ok: false,
          skipped: true,
          error: 'Cancelled.',
        })),
        aborted: true,
      };
    }
    const planned = settled.steps;
    if (settled.changed) {
      // What the person typed is now part of the plan, so it is screened like
      // anything else — the answer to a question is not a way around the policy.
      const rescreened = screenPlan(planned, (id) => this.skills.get(id));
      if (!rescreened.allowed) {
        ctx.say(refusalFor(rescreened.reason));
        return {
          ok: false,
          ran: 0,
          outcomes: planned.map((s) => ({
            skill: s.skill,
            ok: false,
            skipped: true,
            error: 'Refused.',
          })),
          aborted: true,
        };
      }
    }

    // Plan First's gate: only when there is something in the plan actually
    // worth approving in advance. A plan of entirely safe steps falls through
    // to the ordinary "right then" announcement below, same as every other
    // mode — this is what keeps harmless requests just as quiet under this
    // mode as under the other two.
    // A step the person already approved on an earlier card is not asked about
    // again here either — see `ExecutorOptions.approvedStep`.
    const hasConsequentialStep = planned.some(
      (s) =>
        effectiveRisk(this.skills.get(s.skill), s.args) === 'confirm' &&
        options.approvedStep?.(s) !== true,
    );
    // Same reasoning as the per-step guard check below, applied to the whole
    // plan: a card must never appear in front of something that would then be
    // refused. Checked eagerly, before the card would be drawn, rather than
    // discovered mid-plan — a batch approval covering a step that can never
    // run is worse than no batching at all, so a plan with a refusal in it
    // just falls back to asking (or refusing) step by step, same as `doIt`.
    const hasGuardedStep = planned.some((s) => {
      const skill = this.skills.get(s.skill);
      return Boolean(skill?.guard?.(s.args));
    });
    const usingPlanApproval = mode === 'planFirst' && hasConsequentialStep && !hasGuardedStep;

    if (usingPlanApproval) {
      const { question, detail } = this.phrasing.planApproval(
        planned.map((s) => {
          const skill = this.skills.get(s.skill);
          return {
            label: skill?.label ?? s.skill,
            consequential: effectiveRisk(skill, s.args) === 'confirm',
          };
        }),
      );
      const approved = await wait(ctx.confirm(question, detail));
      if (!approved) {
        ctx.say(this.phrasing.declined());
        return {
          ok: false,
          ran: 0,
          outcomes: planned.map((s) => ({
            skill: s.skill,
            ok: false,
            skipped: true,
            error: 'Cancelled.',
          })),
          aborted: true,
        };
      }
    } else if (planned.length > 1) {
      // A multi-step plan says what it's about to do first, so the user can
      // stop it before it starts rather than watching it happen. Skipped
      // above because the plan-approval card already said as much.
      const names = planned.map((s) => this.skills.get(s.skill)?.label.toLowerCase() ?? s.skill);
      ctx.say(this.phrasing.rightThen(names));
    }

    let aborted = false;

    // A working copy: asking about a step can complete it in place, or turn
    // "open a game" into three launches, without the plan the caller holds
    // ever being edited.
    const steps = [...planned];

    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]!;
      if (aborted) break;
      if (signal?.aborted) throw new HaltedError();

      const skill = this.skills.get(step.skill);
      if (!skill) {
        outcomes.push({
          skill: step.skill,
          ok: false,
          error: `I don't have an action called “${step.skill}”.`,
        });
        // Never fail silently: a plan step naming a missing action used to end the turn with no reply at all.
        ctx.say(this.phrasing.failed(`I don't have an action called “${step.skill}”, so I couldn't do that.`));
        if (stopOnError) aborted = true;
        continue;
      }

      const activityAt = index;
      const stepLabel = skill.label;
      const report = (state: ActivityState, detail?: string) =>
        options.onActivity?.({
          index: activityAt,
          total: steps.length,
          skill: step.skill,
          label: stepLabel,
          detail,
          state,
          at: Date.now(),
        });

      if (step.say) ctx.say(step.say);

      // Sealed before anything is shown or asked: what runs must be exactly what was put in front of the person
      // (`safety/operation-seal.ts`). Checked again just before the step runs.
      const sealed = operationSeal(step.skill, step.args);

      // Refused outright, before anything is drawn. The registry checks this
      // too and that check is the guarantee; this one exists so that a card
      // never appears in front of an action that would then be declined —
      // which is how people are trained to click through the cards that
      // matter.
      const refusal = skill.guard?.(step.args) ?? null;
      if (refusal) {
        report('failed', refusal);
        // Refused on purpose: that is its own kind of failure, whatever the sentence says.
        outcomes.push({ skill: step.skill, ok: false, error: refusal, failure: 'refused' });
        ctx.say(refusal);
        aborted = true;
        break;
      }

      // What this call is aimed at, for a skill whose effect depends on it
      // (`Skill.assess`) — pressing a control being the case. Asked in every
      // mode and never covered by an approval given earlier: the plan's card,
      // an Allowed Folder and a watch's up-front approval were all given
      // before anyone knew what the button was. A skill that cannot tell
      // answers `ask`, so "I couldn't work out what it does" stops here.
      if (skill.assess && effectiveRisk(skill, step.args) !== 'confirm') {
        const assessed = await wait(skill.assess(step.args, ctx));
        if (assessed.kind === 'refuse') {
          // Not asked about: a permission screen or a window above Atlas is not
          // something a yes can unlock. The plan ends here, and says why.
          report('failed', assessed.message);
          outcomes.push({ skill: step.skill, ok: false, error: assessed.message });
          ctx.say(assessed.message);
          aborted = true;
          break;
        }
        if (assessed.kind === 'ask') {
          const approved = await wait(ctx.confirm(assessed.question, assessed.detail));
          if (!approved) {
            report('skipped', 'You said no.');
            outcomes.push({ skill: step.skill, ok: false, skipped: true, error: 'Cancelled.' });
            ctx.say(this.phrasing.declined());
            aborted = true;
            break;
          }
        }
      }

      // A skill that can show what it is about to do (`Skill.preview`) is
      // asked to, and the card carries *that* — the real list of moves, not
      // "downloads". This runs in every mode and is never preapproved: Plan
      // First's card names steps, not the two hundred files inside one, and
      // Do It's Allowed-Folder softening was agreed to for one file at a time.
      // A bulk change is where an approval has to be about something visible.
      let approvedPreview: string | undefined;
      if (skill.preview && effectiveRisk(skill, step.args) === 'confirm') {
        const preview = await wait(skill.preview(step.args, ctx));

        if (preview.kind === 'nothing') {
          // No consequence, so no card: a question with nothing behind it is
          // how people learn to click through the ones that matter.
          report('done', preview.message);
          outcomes.push({ skill: step.skill, ok: true, message: preview.message });
          ctx.say(preview.message);
          continue;
        }

        if (preview.kind === 'refuse') {
          report('failed', preview.error);
          outcomes.push({ skill: step.skill, ok: false, error: preview.error });
          ctx.say(this.phrasing.failed(preview.error));
          if (stopOnError) aborted = true;
          continue;
        }

        if (preview.kind === 'proceed' || (preview.kind === 'ask' && preview.autoInDoItPlus === true && mode === 'doItPlus' && preview.fingerprint !== undefined)) {
          approvedPreview = preview.fingerprint;
        } else {
          const asked = this.phrasing.confirmPrompt(skill.description);
          const approved = await wait(ctx.confirm(preview.question ?? asked.question, preview.detail));
          if (!approved) {
            report('skipped', 'You said no.');
            outcomes.push({ skill: step.skill, ok: false, skipped: true, error: 'Cancelled.' });
            ctx.say(this.phrasing.declined());
            aborted = true;
            break;
          }
          approvedPreview = preview.fingerprint;
        }
      }

      // Plan First already put this exact step in front of the user as part
      // of the whole-plan approval above — asking again here would be the
      // "trip back to the keyboard" this mode exists to avoid.
      else if (effectiveRisk(skill, step.args) === 'confirm' && !usingPlanApproval) {
        // See this file's doc comment: the one case that quietly runs
        // without asking even though its risk is `confirm`. Checked only in
        // `doIt` — `confirmActions` picked "ask me anyway" and must keep
        // meaning that.
        const preapproved =
          options.approvedStep?.(step) === true ||
          (mode === 'doItPlus' && !asksEvenInDoItPlus(skill)) ||
          (mode === 'doIt' &&
            (await wait(options.isPreapproved?.(skill, step.args) ?? Promise.resolve(false))));

        if (!preapproved) {
          const argsDetail = Object.values(step.args)
            .filter((v) => v !== undefined && v !== null && v !== '')
            .map(String)
            .join(' · ');

          const said = skill.confirmAs?.(step.args);
          const { question, detail } = said
            ? this.phrasing.confirmPrompt(said)
            : this.phrasing.confirmPrompt(skill.description, argsDetail);
          // A skill that edits files may show WHAT it would change. Read-only, consulted only now,
          // when this card is about to be shown anyway, so it never changes whether one is asked.
          const review = await wait(
            skill.reviewDetail ? skill.reviewDetail(step.args, ctx).catch(() => undefined) : Promise.resolve(undefined),
          );
          const approved = await wait(ctx.confirm(question, detail, review ? { review } : undefined));
          if (!approved) {
            report('skipped', 'You said no.');
            outcomes.push({ skill: step.skill, ok: false, skipped: true, error: 'Cancelled.' });
            ctx.say(this.phrasing.declined());
            aborted = true;
            break;
          }
        }
      }

      // The details must be the ones that were shown. If anything changed them while a card was open, a preview was
      // being built or a reply was being read, the approval no longer covers this and the step does not run.
      if (operationSeal(step.skill, step.args) !== sealed) {
        const why = 'The details of this step changed after you were asked, so I did not run it. Ask me again and I will show you the new details.';
        report('failed', why);
        outcomes.push({ skill: step.skill, ok: false, error: why, failure: 'refused' });
        ctx.say(why);
        aborted = true;
        break;
      }

      // Announced only once every gate has passed, so a step the user is
      // still being asked about does not appear in the panel as under way.
      report('running');
      const invokeStep = () =>
        this.skills.invoke(step.skill, step.args, {
          ...ctx,
          approvedPreview,
          activity: options.onActivity
            ? reporterFor(activityAt, steps.length, step.skill, options.onActivity)
            : undefined,
        });
      let result = await wait(invokeStep());

      // The step named a place Atlas is not allowed to touch. Rather than only
      // reporting that, offer to add the folder — the person's answer, on a
      // card that names it, is the grant. Retried once, and only if they said
      // yes; a no leaves the failure exactly as it was.
      if (!result.ok && ctx.offerFolder && OUTSIDE_FOLDERS.test(result.error ?? '')) {
        if (await wait(ctx.offerFolder(step.args))) {
          result = await wait(invokeStep());
        }
      }
      // Read the machine back where the skill declared how. `ok` stays what the skill said;
      // this only adds whether Atlas could *see* the effect. A miss on an immediate fact (a
      // file that was just created) is said out loud; a slow one is only recorded.
      let verified: StepOutcome['verified'];
      let evidence: string | undefined;
      if (result.ok && skill.verify && options.verify) {
        const specs = skill.verify(step.args, result);
        if (specs.length) {
          const probed = await wait(options.verify(specs, signal));
          const summary = summarizeProbes(probed);
          if (summary) {
            verified = summary.verified;
            evidence = summary.evidence;
          }
          const missed = probed.find((r) => r.state === 'contradicted' && r.probe.announce);
          if (missed) ctx.say(`⚠️ “${skill.label}” reported success, but ${missed.evidence}.`);
        }
      }

      report(result.ok ? 'done' : 'failed', result.ok ? result.message : result.error);
      outcomes.push({
        skill: step.skill,
        ok: result.ok,
        message: result.message,
        error: result.error,
        data: result.data,
        undo: result.undo,
        ...(verified ? { verified, evidence } : {}),
      });

      if (result.ok) {
        // Quiet when the skill rendered its own output, so the transcript
        // never says the same thing twice.
        if (result.message && !result.spoken) {
          // `aloud` rides through to the surface, which is the only layer that
          // can actually keep quiet about it.
          // The skill's declaration is the default; a single result may
          // override it.
          ctx.say(result.message, {
            aloud: result.aloud ?? skill.aloud,
            ...(result.review ? { review: result.review } : {}),
          });
        }
      } else {
        ctx.say(this.phrasing.failed(result.error ?? "That didn't work."));
        if (stopOnError) aborted = true;
      }
    }

    // A plan that stopped early still has to account for every step it named.
    //
    // Without this, `outcomes` simply ends where the plan did, and anything
    // reading it — the transcript's "X of Y actions" disclosure above all —
    // takes Y from the steps that were *reached* rather than the steps that
    // were *planned*. A five-step plan that failed at the second reported "1
    // of 2", which reads as a plan that nearly finished instead of one that
    // barely started. The halted path in `run` has always padded for exactly
    // this reason; the other two ways a plan aborts — a failed step and a
    // declined one — now say the same thing the same way.
    //
    // `Skipped.` and not `Cancelled.`: the step the person actually declined
    // already carries that, and the steps behind it were never put to them.
    if (aborted) {
      for (const step of steps.slice(outcomes.length)) {
        outcomes.push({ skill: step.skill, ok: false, skipped: true, error: 'Skipped.' });
      }
    }

    // A part the person chose to leave out is neither a success nor a failure.
    const ran = outcomes.filter((o) => o.ok && !o.skipped).length;
    return {
      ok: ran > 0 && outcomes.every((o) => o.ok),
      ran,
      outcomes,
      aborted,
    };
  }
}

/**
 * Every failed step carries *why* it failed as a closed `FailureKind`, so whatever reads an
 * outcome next — a report, a retry, an agent loop — decides from the kind instead of
 * re-parsing a sentence. The sentence itself is untouched.
 */
function withFailureKinds(outcome: PlanOutcome): PlanOutcome {
  for (const step of outcome.outcomes) {
    if (step.ok || step.failure) continue;
    step.failure = outcome.halted && /^Halted\.?$/.test(step.error ?? '')
      ? 'halted'
      : classifyFailure(step.error, { skipped: step.skipped });
  }
  return outcome;
}
