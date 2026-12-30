'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { createEditorTestConfig, runConnectionTest } = require('../lib/connection-test');

function fakeSnowflake(connection) {
  return { createConnection: () => connection };
}

function makePrivateKey() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  }).privateKey;
}

test('builds a connection test from unsaved editor settings and credentials', async () => {
  const privateKey = makePrivateKey();
  const config = await createEditorTestConfig(undefined, {
    config: {
      account: 'https://org-account.snowflakecomputing.com',
      username: 'editor-user',
      authMethod: 'keypair',
      keySource: 'credentials',
      role: 'ANALYST',
      sessionParameters: '{"TIMEZONE":"UTC"}',
      workloadIdentityAwsUseOutboundToken: false
    },
    credentials: { privateKey, passphrase: '' }
  });

  assert.equal(config.connectionOptions.account, 'org-account');
  assert.equal(config.connectionOptions.username, 'editor-user');
  assert.equal(config.connectionOptions.role, 'ANALYST');
  assert.match(config.connectionOptions.privateKey, /BEGIN PRIVATE KEY/);
  assert.match(config.fingerprint, /^SHA256:/);
  assert.deepEqual(config.settings.sessionParameters, { TIMEZONE: 'UTC' });
});

test('uses the deployed key when the editor credential field is unchanged and blank', async () => {
  const privateKey = makePrivateKey();
  const configNode = {
    settings: {
      account: 'old-account',
      username: 'old-user',
      authMethod: 'keypair',
      keySource: 'credentials',
      sessionParameters: {},
      workloadIdentityAwsUseOutboundToken: false
    },
    connectionOptions: { privateKey }
  };
  const config = await createEditorTestConfig(configNode, {
    config: {
      account: 'new-account',
      username: 'new-user',
      authMethod: 'keypair',
      keySource: 'credentials',
      sessionParameters: '{}',
      workloadIdentityAwsUseOutboundToken: false
    },
    credentials: { privateKey: '', passphrase: '' }
  });

  assert.equal(config.connectionOptions.account, 'new-account');
  assert.equal(config.connectionOptions.username, 'new-user');
  assert.equal(config.connectionOptions.privateKey, privateKey);
});

test('prefers a newly entered key over the deployed key and redacts it from test errors', async () => {
  const deployedKey = makePrivateKey();
  const submittedKey = makePrivateKey();
  const configNode = {
    settings: {
      account: 'org-account',
      username: 'service',
      authMethod: 'keypair',
      keySource: 'credentials',
      sessionParameters: {},
      workloadIdentityAwsUseOutboundToken: false
    },
    connectionOptions: { privateKey: deployedKey }
  };
  const config = await createEditorTestConfig(configNode, {
    config: {
      account: 'org-account',
      username: 'service',
      authMethod: 'keypair',
      keySource: 'credentials',
      sessionParameters: '{}',
      workloadIdentityAwsUseOutboundToken: false
    },
    credentials: { privateKey: submittedKey, passphrase: '' }
  });
  assert.notEqual(config.connectionOptions.privateKey, deployedKey);

  const failing = {
    connect(callback) { callback(new Error(`driver echoed ${submittedKey}`)); },
    destroy(callback) { callback(); }
  };
  await assert.rejects(
    runConnectionTest(fakeSnowflake(failing), config),
    (error) => error.message.includes('[REDACTED]') && !error.message.includes(submittedKey)
  );
});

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
