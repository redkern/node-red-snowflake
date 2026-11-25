'use strict';

const { readFileSync } = require('node:fs');

const source = readFileSync('docs/spec.md', 'utf8');
const declared = [...source.matchAll(/^\| (SNF-[A-Z]+-\d+) \|/gm)].map((match) => match[1]);
const references = [...source.matchAll(/SNF-[A-Z]+-\d+/g)].map((match) => match[0]);
const unique = new Set(declared);
if (!declared.length) throw new Error('No SNF requirement IDs are declared in docs/spec.md');
if (unique.size !== declared.length) throw new Error('Duplicate SNF requirement IDs in docs/spec.md');
const missing = [...new Set(references)].filter((id) => !unique.has(id));
if (missing.length) throw new Error(`Undeclared SNF requirement IDs: ${missing.join(', ')}`);
console.log(`Validated ${declared.length} SNF requirement IDs`);