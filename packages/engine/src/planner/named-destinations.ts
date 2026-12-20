/**
 * Folders a request names as WHERE something should end up: "put it in a folder called Backups".
 * A plan that never mentions such a folder has ignored half the request (a model once answered
 * "back this up into a folder called Backups" with a plain copy beside the original).
 */
export function namedDestinations(text: string): string[] {
  const re =
    /\b(?:in|into|to)\s+(?:a|the)\s+(?:new\s+)?(?:folder|directory)\s+(?:called|named)\s+(?:["“']([^"”'\n]{1,60})["”']|([A-Za-z0-9][\w-]{0,40}))/gi;
  return [...text.matchAll(re)].map((m) => (m[1] ?? m[2])!.trim());
}
