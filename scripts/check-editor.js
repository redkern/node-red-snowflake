'use strict';

const { existsSync, readFileSync } = require('node:fs');
const vm = require('node:vm');

const html = readFileSync('nodes/snowflake.html', 'utf8');
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const catalogPath = 'nodes/locales/en-US/snowflake.json';
const helpPath = 'nodes/locales/en-US/snowflake.html';
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
const help = readFileSync(helpPath, 'utf8');
if (!catalog.snowflake?.palette?.query || !catalog.snowflake?.palette?.load) throw new Error('Snowflake message catalog is incomplete');
for (const type of ['redkern-snowflake-config', 'redkern-snowflake-query', 'redkern-snowflake-load']) {
  if (!help.includes(`data-help-name="${type}"`)) throw new Error(`Missing localized help for ${type}`);
}
const runtimeFile = manifest['node-red']?.nodes?.['redkern-snowflake'];
if (runtimeFile !== 'nodes/snowflake.js' || !existsSync(runtimeFile)) throw new Error('Node-RED metadata must point to nodes/snowflake.js');
if (!existsSync(runtimeFile.replace(/\.js$/, '.html'))) throw new Error('Node-RED editor HTML must match the runtime module basename');
const script = html.match(/<script type="text\/javascript">([\s\S]*?)<\/script>/)?.[1];
if (!script) throw new Error('Editor JavaScript block is missing');
new vm.Script(script, { filename: 'nodes/snowflake.html' });

const types = ['redkern-snowflake-config', 'redkern-snowflake-query', 'redkern-snowflake-load'];
for (const type of types) {
  if (!html.includes(`data-template-name="${type}"`)) throw new Error(`Missing editor template for ${type}`);
  if (!html.includes(`RED.nodes.registerType('${type}'`)) throw new Error(`Missing editor registration for ${type}`);
}
for (const icon of ['redkern-snowflake-query.svg', 'redkern-snowflake-load.svg']) {
  if (!existsSync(`nodes/icons/${icon}`)) throw new Error(`Missing editor icon ${icon}`);
}
console.log('Validated editor templates, registrations, JavaScript, and icons');