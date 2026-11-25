'use strict';

// Compares captured messages from the legacy function-node Snowflake path and the
// redkern query node in legacy mode. Usage:
//   node scripts/compare-legacy-output.js old.json new.json
// Each file is a JSON object keyed by case name ("success", "sqlError", "emptySql", ...)
// whose values are the complete msg objects captured after the Snowflake step.

const { readFileSync } = require('node:fs');

const [oldFile, newFile] = process.argv.slice(2);
if (!oldFile || !newFile) {
  console.error('Usage: node scripts/compare-legacy-output.js old.json new.json');
  process.exit(2);
}

const oldCases = JSON.parse(readFileSync(oldFile, 'utf8'));
const newCases = JSON.parse(readFileSync(newFile, 'utf8'));
const IGNORED_VALUES = new Set(['snoflakeTimings', '_msgid', 'redkern']);

function shape(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length ? [shape(value[0])] : [];
  if (typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, shape(value[key])]));
  }
  return typeof value;
}

function diff(a, b, path, out) {
  const sa = JSON.stringify(a);
  const sb = JSON.stringify(b);
  if (sa === sb) return;
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[key], b[key], `${path}.${key}`, out);
    return;
  }
  out.push(`${path}: legacy=${sa} new=${sb}`);
}

let failures = 0;
for (const name of new Set([...Object.keys(oldCases), ...Object.keys(newCases)])) {
  const before = oldCases[name];
  const after = newCases[name];
  const problems = [];
  if (!before || !after) {
    problems.push(`case missing in ${before ? 'new' : 'legacy'} capture`);
  } else {
    const strip = (msg) => Object.fromEntries(Object.entries(msg).filter(([key]) => key !== 'redkern' && key !== '_msgid'));
    diff(shape(strip(before)), shape(strip(after)), 'shape', problems);
    for (const key of Object.keys(before)) {
      if (IGNORED_VALUES.has(key)) continue;
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) problems.push(`value msg.${key} differs`);
    }
    const extra = Object.keys(after).filter((key) => !(key in before) && key !== 'redkern' && key !== '_msgid');
    if (extra.length) problems.push(`new-only fields: ${extra.join(', ')}`);
  }
  failures += problems.length ? 1 : 0;
  console.log(`${problems.length ? 'DIFF' : 'SAME'} ${name}`);
  for (const problem of problems) console.log(`  - ${problem}`);
}
process.exit(failures ? 1 : 0);
