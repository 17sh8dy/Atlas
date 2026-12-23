/**
 * What "Do It +" still asks about, whatever else it lets through.
 *
 * Do It + exists for someone who trusts the task and wants far fewer questions: building a
 * project, writing files, running its tests, committing. It does NOT remove the stop in front of
 * the things that cannot be taken back or that leave this computer, and this file is the whole
 * list of them in one place so a reader can check it.
 *
 *   · deleting for good, and emptying a folder or the Recycle Bin;
 *   · installing, updating or uninstalling software;
 *   · publishing: `git push`, a deploy;
 *   · throwing work away: discarding changes, clearing notes, deleting a setup;
 *   · ending a process, closing a window, restarting an app or Explorer;
 *   · power: shutdown, sleep, restart;
 *   · system settings that outlive the session (environment variables);
 *   · driving another program's UI.
 *
 * The rule when a skill is not named here but sounds like one of these (its id says delete,
 * remove, erase, wipe, format, uninstall, shutdown, kill, discard, purge) is that it asks too:
 * a skill added later should fail safe, not quietly run under a mode that skips questions.
 *
 * This never softens anything else: `guard` refusals, the content policy, Allowed Folders, the
 * UI-consequence check (`Skill.assess`), a bulk skill's own preview and the emergency stop all
 * apply in Do It + exactly as they do in every other mode.
 */

import type { Skill } from '@atlas/core';

export const ALWAYS_ASK_IN_DO_IT_PLUS: ReadonlySet<string> = new Set([
  'files.delete',
  'storage.emptyFolder',
  'system.emptyRecycleBin',
  'apps.install',
  'apps.update',
  'apps.uninstall',
  'git.push',
  'git.discardChanges',
  'project.deploy',
  'notes.clear',
  'setup.delete',
  'environment.setSystem',
  'environment.deleteSystem',
  'system.endProcess',
  'window.close',
  'app.restart',
  'system.restartExplorer',
  'system.power',
  'system.sleep',
  'system.shutdownIn',
  'ui.drive',
  // Its own preview applies the execution mode (and still asks about risky commands in every mode).
  // Listed so that, should it ever run without that preview, it asks.
  'powershell.run',
  // A quick scan leaves anything found to Defender's own settings (usually quarantine), and either
  // scan runs for minutes: the person starts it, never a mode that skips questions.
  'security.defenderScan',
]);

// A verb counts where a word starts: at the start of an id segment (`files.deleteAll`) or at a capital
// (`storage.emptyAndPurge`), not in the middle of another word (`engine.searchSkills` is not "kill").
const SOUNDS_DESTRUCTIVE = /(?:^|\.)(?:delete|remove|erase|wipe|format|uninstall|shutdown|kill|terminate|discard|purge)|(?:Delete|Remove|Erase|Wipe|Format|Uninstall|Shutdown|Kill|Terminate|Discard|Purge)/;

/** Named like a destructive verb but only the opposite: these undo a pending destructive action. */
const NOT_DESTRUCTIVE: ReadonlySet<string> = new Set(['system.shutdownCancel']);

/** True when Do It + must still ask before running this skill. */
export function asksEvenInDoItPlus(skill: Pick<Skill, 'id'>): boolean {
  if (ALWAYS_ASK_IN_DO_IT_PLUS.has(skill.id)) return true;
  return !NOT_DESTRUCTIVE.has(skill.id) && SOUNDS_DESTRUCTIVE.test(skill.id);
}
