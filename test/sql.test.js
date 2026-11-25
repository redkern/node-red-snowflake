'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { firstKeyword, isRetryableRead, isSingleStatement, normalizeAccount } = require('../lib/sql');
const { normalizeSessionParameters } = require('../lib/sql');

test('accepts one statement with semicolons inside literals and comments', () => {
  assert.equal(isSingleStatement("SELECT ';' AS value /* ; */ -- ;\n"), true);
  assert.equal(isSingleStatement("SELECT $$semi; -- not a comment /* still text */$$ AS value;"), true);
  assert.equal(isSingleStatement('SELECT $body$semi; -- literal$body$ AS value;'), true);
  assert.equal(isSingleStatement('SELECT 1;'), true);
});

test('rejects trailing and embedded second statements', () => {
  assert.equal(isSingleStatement('SELECT 1; DROP TABLE t'), false);
  assert.equal(isSingleStatement('SELECT 1; /* comment */ DELETE FROM t'), false);
  assert.equal(isSingleStatement('SELECT $$value$$; DROP TABLE t'), false);
});

test('classifies retry-safe statements after leading comments', () => {
  assert.equal(firstKeyword(' /* comment */ SELECT 1'), 'SELECT');
  assert.equal(isRetryableRead('-- read\nSHOW TABLES'), true);
  assert.equal(isRetryableRead('CALL do_work()'), false);
});

test('normalizes Snowflake hostnames without changing locator format', () => {
  assert.equal(normalizeAccount('https://xy12345.eu-west-1.snowflakecomputing.com/'), 'xy12345.eu-west-1');
  assert.equal(normalizeAccount('org-account'), 'org-account');
});
test('validates session parameters and keeps palette-owned parameters out of them', () => {
  assert.deepEqual(normalizeSessionParameters('{"timezone":"UTC","WEEK_START":1,"QUOTED_IDENTIFIERS_IGNORE_CASE":false}'), {
    TIMEZONE: 'UTC', WEEK_START: 1, QUOTED_IDENTIFIERS_IGNORE_CASE: false
  });
  assert.deepEqual(normalizeSessionParameters(''), {});
  assert.throws(() => normalizeSessionParameters('[]'), /JSON object/);
  assert.throws(() => normalizeSessionParameters('{"MULTI_STATEMENT_COUNT":0}'), /cannot be set here/);
  assert.throws(() => normalizeSessionParameters('{"QUERY_TAG":"x"}'), /cannot be set here/);
  assert.throws(() => normalizeSessionParameters('{"BAD KEY":"x"}'), /Invalid session parameter name/);
  assert.throws(() => normalizeSessionParameters('{"TIMEZONE":{"a":1}}'), /string, finite number, or boolean/);
});
