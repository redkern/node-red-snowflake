'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runConnectionTest } = require('../lib/connection-test');

function fakeSnowflake(connection) {
  return { createConnection: () => connection };
}

test('connection test is bounded by the login timeout and always destroys the connection', async () => {
  let destroyed = false;
  const connection = {
    connect() {},
    destroy(callback) { destroyed = true; callback(); }
  };
  await assert.rejects(
    runConnectionTest(fakeSnowflake(connection), { connectionOptions: {}, settings: {} }, { loginTimeoutMs: 20 }),
    { status: 408, code: 'SNOWFLAKE_TEST_TIMEOUT', message: 'Snowflake login timed out' }
  );
  assert.equal(destroyed, true);
});

test('connection test returns identity, applies session parameters, and redacts driver errors', async () => {
  let parameters;
  const ok = {
    connect(callback) { callback(); },
    execute(options) {
      parameters = options.parameters;
      options.complete(null, {}, [{ CURRENT_USER: 'SVC', CURRENT_ROLE: 'R', CURRENT_WAREHOUSE: 'W' }]);
    },
    destroy(callback) { callback(); }
  };
  const configNode = { connectionOptions: {}, settings: { sessionParameters: { TIMEZONE: 'UTC', MULTI_STATEMENT_COUNT: 5 } }, fingerprint: 'SHA256:x' };
  const result = await runConnectionTest(fakeSnowflake(ok), configNode);
  assert.deepEqual(result, { success: true, user: 'SVC', role: 'R', warehouse: 'W', fingerprint: 'SHA256:x' });
  assert.equal(parameters.TIMEZONE, 'UTC');
  assert.equal(parameters.MULTI_STATEMENT_COUNT, 1);

  const failing = {
    connect(callback) { callback(Object.assign(new Error('JWT token invalid: SECRET-KEY'), { code: 390144 })); },
    execute() { assert.fail('must not execute a query after failed authentication'); },
    destroy(callback) { callback(); }
  };
  await assert.rejects(
    runConnectionTest(fakeSnowflake(failing), { connectionOptions: {}, settings: {}, redactText: (text) => text.replace('SECRET-KEY', '[REDACTED]') }),
    { status: 422, code: 'SNOWFLAKE_TEST_FAILED', message: 'JWT token invalid: [REDACTED]' }
  );
});
