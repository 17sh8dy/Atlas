/**
 * Which PowerShell scripts are verifiably read-only, so Do It + may run them without the script card.
 *
 * This is deliberately a parser for a tiny language, not a filter over a bigger one. A script
 * qualifies only if it is ONE line that is exactly: an allowlisted cmdlet by its full name (so no
 * alias such as `ls`, `gc` or `dir`), then parameters taken from that cmdlet's own allowlist
 * (full names only: PowerShell accepts abbreviations, and an abbreviation is not accepted here),
 * each followed, where it takes one, by a plain value. Everything that lets text become behaviour is
 * absent from the grammar rather than blacklisted: no pipeline, `;`, `&`, `.`-sourcing, `$` variable
 * or `$(...)` substitution, backtick, redirection, script block, subexpression, array/hash literal,
 * wildcard, `..`, `~`, `%VAR%`, provider path (`HKLM:`, `Env:`, `Cert:`), UNC or rooted path.
 * Anything this does not recognise returns false, and false means "ask as before".
 *
 * It grants nothing by itself: `powershellRefusal`, Allowed Folders, the emergency stop, the time
 * limit and Rust's own check all still apply, and every other mode still shows the script.
 */

import { powershellRefusal } from './powershell-policy';

/** Parameters that take a value, and switches, per cmdlet. Lower-case, without the dash. */
const CMDLETS: Readonly<Record<string, { values: readonly string[]; switches: readonly string[] }>> = {
  'get-childitem': { values: ['path', 'literalpath', 'filter', 'depth'], switches: ['recurse', 'name', 'file', 'directory', 'force'] },
  'get-content': { values: ['path', 'literalpath', 'totalcount', 'tail', 'head'], switches: ['raw'] },
  'get-item': { values: ['path', 'literalpath'], switches: [] },
  'test-path': { values: ['path', 'literalpath', 'pathtype'], switches: [] },
  'resolve-path': { values: ['path', 'literalpath'], switches: [] },
  'get-location': { values: [], switches: [] },
  'get-date': { values: ['format', 'uformat'], switches: [] },
  'get-process': { values: ['name', 'id'], switches: [] },
  'get-host': { values: [], switches: [] },
};

/** Characters that never appear in a qualifying script, quoted or not. */
const FORBIDDEN = /[|;&<>$`(){}[\]@*?%#!,\r\n‘’“”]/;

/** Split on spaces outside quotes; null if a quote is left open or touches other text. */
function tokenize(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === ' ' || line[i] === '\t') {
      i++;
      continue;
    }
    const q = line[i]!;
    if (q === "'" || q === '"') {
      const end = line.indexOf(q, i + 1);
      if (end < 0 || line[end + 1] === q) return null; // unterminated, or a doubled quote
      const after = line[end + 1];
      if (after !== undefined && after !== ' ' && after !== '\t') return null;
      out.push(line.slice(i, end + 1));
      i = end + 1;
    } else {
      let j = i;
      while (j < line.length && line[j] !== ' ' && line[j] !== '\t') {
        if (line[j] === "'" || line[j] === '"') return null;
        j++;
      }
      out.push(line.slice(i, j));
      i = j;
    }
  }
  return out;
}

function plainValue(token: string): boolean {
  const quoted = /^(['"]).*\1$/.test(token);
  const v = quoted ? token.slice(1, -1) : token;
  if (!v || v.startsWith('-') || v !== v.trim()) return false;
  if (!quoted && !/^[A-Za-z0-9_.:\\/-]+$/.test(v)) return false;
  if (quoted && !/^[A-Za-z0-9_.:\\/ -]+$/.test(v)) return false;
  if (v.split(/[\\/]/).includes('..') || v.includes('..')) return false;
  if (/^[\\/]/.test(v)) return false; // rooted on the current drive, or UNC
  if (/^[A-Za-z]{2,}:/.test(v)) return false; // provider path: HKLM:, Env:, Cert:, Function:
  return true;
}

export function isVerifiedReadOnly(script: string): boolean {
  const line = script.trim();
  if (!line || line.length > 400 || FORBIDDEN.test(line)) return false;
  if (powershellRefusal(line) !== null) return false;
  const tokens = tokenize(line);
  if (!tokens?.length) return false;
  const spec = CMDLETS[tokens[0]!.toLowerCase()];
  if (!spec) return false; // not on the list, or an alias
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!t.startsWith('-')) return false; // a bare value is only valid after a parameter that takes one
    const name = t.slice(1).toLowerCase();
    if (spec.switches.includes(name)) continue;
    if (!spec.values.includes(name)) return false; // unknown, abbreviated, or `-name:value`
    const value = tokens[++i];
    if (value === undefined || !plainValue(value)) return false;
  }
  return true;
}
