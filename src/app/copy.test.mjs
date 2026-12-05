// No em or en dashes in anything a user sees: screen text, messages, and
// exported statements. Comments are fine (nobody sees them). Dates read
// "26 Feb 2026 to 28 Feb 2026"; financial years "FY 2026-27".
//
//   node src/app/copy.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('.', import.meta.url);
const files = [
  ...readdirSync(dir).filter(f => /\.(ts|tsx)$/.test(f)),
  ...readdirSync(new URL('components/', dir)).filter(f => /\.tsx$/.test(f)).map(f => 'components/' + f),
];

// Dashes outside comments (a small lexer: strings and JSX text count, comments do not).
function visibleDashes(src) {
  const found = [];
  let mode = null, line = 1;
  for (let i = 0; i < src.length; i++) {
    const c = src[i], nx = src[i + 1];
    if (c === '\n') line++;
    if (mode === null) {
      if (c === '/' && nx === '/') { mode = 'line'; i++; continue; }
      if (c === '/' && nx === '*') { mode = 'block'; i++; continue; }
      if (c === '"' || c === "'" || c === '`') mode = c;
      else if (c === '—' || c === '–') found.push(line);
    } else if (mode === 'line') { if (c === '\n') mode = null; }
    else if (mode === 'block') { if (c === '*' && nx === '/') { mode = null; i++; } }
    else if (c === '\\') i++;
    else if (c === mode) mode = null;
    else if (c === '—' || c === '–') found.push(line);
  }
  return found;
}

const offenders = files.flatMap(f => visibleDashes(readFileSync(new URL(f, dir), 'utf8')).map(l => `${f}:${l}`));
assert.deepEqual(offenders, [], `em/en dash in user-visible text:\n${offenders.join('\n')}`);
assert.deepEqual(visibleDashes("const a = 'x — y'; // ok — comment"), [1], 'self-check: finds a dash in a string, ignores the comment');

console.log(`✓ copy checks pass (no em/en dashes in user-visible text across ${files.length} files)`);
