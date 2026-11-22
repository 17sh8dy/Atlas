/**
 * "actually, call it ideas.txt instead" right after creating a file (2.10, Brandon's go-ahead 2026-11-21).
 *
 * The capability shelf already offered files.rename for this wording, and the local model still chose to overwrite or
 * rewrite the file, every run. A rename of the one thing the previous request made has a single obvious action, so Atlas
 * takes it itself: the file comes from Atlas's own record (short-term memory), not from a model's guess, and the step
 * goes through the executor like any other, so the selected mode decides whether it asks.
 *
 * Deliberately narrow: the WHOLE message must be the rename (a sentence that also asks for something else goes to the
 * agent as before), the new name must be a bare file name with an extension (no path, no folder change), and the
 * caller only uses it when exactly one file was made or changed by the previous request.
 */

/** Words that may lead the sentence: "actually, ", "on second thought, ", "let's ", "can you ". */
const LEAD = String.raw`(?:(?:actually|ok(?:ay)?|oh|oops|hmm|no|wait|sorry|on\s+second\s+thought|instead|and|so|then|now)[\s,.!-]+)*(?:(?:let'?s|lets|please|pls|can\s+you|could\s+you|would\s+you|will\s+you|just|i\s+want\s+to|i'?d\s+like\s+to)\s+)*`;
/** The thing being renamed: a pronoun or "the file", never a named file (that names its own target). */
const THING = String.raw`(?:it|that|this|the\s+file|that\s+file|this\s+file|the\s+document)`;
/** A bare file name with an extension: no slashes, colons or other characters a name cannot have. */
const NAME = String.raw`["“'‘]?([^\s"”'’\\/:*?<>|]{1,120}\.[A-Za-z0-9]{1,8})["”'’]?`;
const TAIL = String.raw`(?:\s+instead)?(?:\s+(?:please|pls|thanks|thank\s+you))?\s*[.!]*\s*$`;

const SHAPES: readonly RegExp[] = [
  // call it X / name it X / rename it to X / retitle it X
  new RegExp(String.raw`^\s*${LEAD}(?:call|name|rename|retitle)\s+${THING}\s+(?:to\s+|as\s+)?${NAME}${TAIL}`, 'i'),
  // change its name to X / change the name to X / change the file's name to X
  new RegExp(String.raw`^\s*${LEAD}change\s+(?:its|the|the\s+file'?s|that\s+file'?s)\s+name\s+to\s+${NAME}${TAIL}`, 'i'),
  // make the name X / make it be called X
  new RegExp(String.raw`^\s*${LEAD}(?:make\s+(?:the|its)\s+name|make\s+it\s+(?:be\s+)?called)\s+${NAME}${TAIL}`, 'i'),
];

/** The new name, when the whole message is a rename of "it"; otherwise null. */
export function renameFollowUp(text: string): string | null {
  const t = text.trim();
  if (!t || t.length > 200) return null;
  for (const re of SHAPES) {
    const m = re.exec(t);
    if (m?.[1] && !/^\.+$/.test(m[1])) return m[1];
  }
  return null;
}
