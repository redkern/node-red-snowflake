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

function makeEditorBody(settings = {}, credentials = {}) {
  return {
    config: {
      account: 'org-account',
      username: 'service',
      authMethod: 'keypair',
      workloadIdentityProvider: 'AWS',
      workloadIdentityAwsUseOutboundToken: false,
      keySource: 'credentials',
      privateKeyPath: '',
      privateKeyEnv: '',
      role: '',
      warehouse: '',
      database: '',
      schema: '',
      queryTag: '',
      sessionParameters: '{}',
      statementTimeoutS: '300',
      cancelGraceS: '10',
      loginTimeoutS: '30',
      loadTimeoutS: '300',
      loadPollIntervalMs: '5000',
      closeCancelMs: '5000',
      maxRows: '10000',
      failOnTruncate: false,
      retries: '2',
      bigNumbersAs: 'string',
      chunkSize: '1000',
      maxBatchRows: '10000',
      arrayBindingThreshold: '100000',
      allowStageBinding: false,
      tmpDir: '',
      loadFileRoots: '',
      loadMode: 'copy',
      loadFormat: 'ndjson',
      fileFormat: '',
      onError: 'abort_statement',
      purge: false,
      waitForLoad: false,
      maxLoadBytes: '262144000',
      max: '4',
      min: '0',
      acquireTimeoutMs: '30000',
      idleTimeoutMs: '60000',
      evictionRunIntervalMs: '30000',
      startQueueTimeoutMs: '30000',
      closeDrainMs: '5000',
      ...settings
    },
    credentials: {
      privateKey: '',
      passphrase: '',
      ...credentials
    }
  };
}

test('builds a connection test from unsaved editor settings and credentials', async () => {
  const privateKey = makePrivateKey();
  const config = await createEditorTestConfig(undefined, makeEditorBody({
    account: 'https://org-account.snowflakecomputing.com',
    username: 'editor-user',
    role: 'ANALYST',
    sessionParameters: '{"TIMEZONE":"UTC"}'
  }, { privateKey }));

  assert.equal(config.connectionOptions.account, 'org-account');
  assert.equal(config.connectionOptions.username, 'editor-user');
  assert.equal(config.connectionOptions.role, 'ANALYST');
  assert.match(config.connectionOptions.privateKey, /BEGIN PRIVATE KEY/);
  assert.match(config.fingerprint, /^SHA256:/);
  assert.deepEqual(config.settings.sessionParameters, { TIMEZONE: 'UTC' });
});

test('reports when no key is available to the form or deployed config', async () => {
  await assert.rejects(
    createEditorTestConfig(undefined, makeEditorBody()),
    {
      status: 422,
      code: 'SNOWFLAKE_KEY_MISSING',
      message: 'Private key is required for key-pair authentication'
    }
  );
  await assert.rejects(
    createEditorTestConfig(undefined, makeEditorBody({}, { privateKey: '__PWRD__' })),
    {
      status: 422,
      code: 'SNOWFLAKE_KEY_MISSING',
      message: 'No deployed private key is available; enter the private key to test this configuration.'
    }
  );
});

test('reuses a masked deployed key only if every editor setting is unchanged', async () => {
  const privateKey = makePrivateKey();
  const originalBody = makeEditorBody({}, { privateKey });
  const deployedConfig = await createEditorTestConfig(undefined, originalBody);
  const maskedBody = makeEditorBody(originalBody.config, { privateKey: '__PWRD__', passphrase: '__PWRD__' });
  const reusedConfig = await createEditorTestConfig(deployedConfig, maskedBody);
  assert.equal(reusedConfig.connectionOptions.privateKey, deployedConfig.connectionOptions.privateKey);

  const numericSettings = new Set([
    'statementTimeoutS', 'cancelGraceS', 'loginTimeoutS', 'loadTimeoutS', 'loadPollIntervalMs', 'closeCancelMs',
    'maxRows', 'retries', 'chunkSize', 'maxBatchRows', 'arrayBindingThreshold', 'maxLoadBytes', 'max', 'min',
    'acquireTimeoutMs', 'idleTimeoutMs', 'evictionRunIntervalMs', 'startQueueTimeoutMs', 'closeDrainMs'
  ]);
  const booleanSettings = new Set([
    'workloadIdentityAwsUseOutboundToken', 'failOnTruncate', 'allowStageBinding', 'purge', 'waitForLoad'
  ]);
  const enumChanges = {
    authMethod: 'workloadIdentity',
    workloadIdentityProvider: 'AZURE',
    keySource: 'file',
    bigNumbersAs: 'number',
    loadMode: 'snowpipe',
    loadFormat: 'csv',
    onError: 'continue'
  };
  for (const field of Object.keys(originalBody.config)) {
    const changedSettings = { ...originalBody.config };
    if (field === 'sessionParameters') changedSettings[field] = '{"TIMEZONE":"UTC"}';
    else if (booleanSettings.has(field)) changedSettings[field] = !changedSettings[field];
    else if (numericSettings.has(field)) changedSettings[field] = String(Number(changedSettings[field]) + 1);
    else changedSettings[field] = enumChanges[field] || `${changedSettings[field]}-changed`;
    const changedBody = makeEditorBody(changedSettings, { privateKey: '__PWRD__' });

    if (field === 'authMethod') {
      const config = await createEditorTestConfig(deployedConfig, changedBody);
      assert.equal(config.connectionOptions.privateKey, undefined, `${field} must not reuse the key`);
    } else {
      await assert.rejects(
        createEditorTestConfig(deployedConfig, changedBody),
        { code: 'SNOWFLAKE_KEY_INPUT_REQUIRED' },
        `${field} change must require the key again`
      );
    }
  }

  await assert.rejects(
    createEditorTestConfig(deployedConfig, makeEditorBody(originalBody.config, {
      privateKey: '__PWRD__',
      passphrase: 'changed passphrase'
    })),
    { code: 'SNOWFLAKE_KEY_INPUT_REQUIRED', message: 'Passphrase changed; enter the private key to test the edited credentials.' }
  );
});

test('uses the entered key and redacts it from test errors', async () => {
  const submittedKey = makePrivateKey();
  const config = await createEditorTestConfig(undefined, makeEditorBody({}, { privateKey: submittedKey }));
  assert.match(config.connectionOptions.privateKey, /BEGIN PRIVATE KEY/);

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
