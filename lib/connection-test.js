'use strict';

const kit = require('@redkern/node-red-kit');
const { resolvePrivateKey } = require('./auth');
const { normalizeAccount, normalizeSessionParameters } = require('./sql');
const { buildConnectionOptions } = require('./pool');

const TEST_SQL = 'SELECT CURRENT_USER() AS CURRENT_USER, CURRENT_ROLE() AS CURRENT_ROLE, CURRENT_WAREHOUSE() AS CURRENT_WAREHOUSE';
const EDITOR_SETTINGS = [
  'account',
  'username',
  'authMethod',
  'workloadIdentityProvider',
  'workloadIdentityAwsUseOutboundToken',
  'keySource',
  'privateKeyPath',
  'privateKeyEnv',
  'role',
  'warehouse',
  'database',
  'schema',
  'queryTag',
  'sessionParameters',
  'statementTimeoutS',
  'cancelGraceS',
  'loginTimeoutS',
  'loadTimeoutS',
  'loadPollIntervalMs',
  'closeCancelMs',
  'maxRows',
  'failOnTruncate',
  'retries',
  'bigNumbersAs',
  'chunkSize',
  'maxBatchRows',
  'arrayBindingThreshold',
  'allowStageBinding',
  'tmpDir',
  'loadFileRoots',
  'loadMode',
  'loadFormat',
  'fileFormat',
  'onError',
  'purge',
  'waitForLoad',
  'maxLoadBytes',
  'max',
  'min',
  'acquireTimeoutMs',
  'idleTimeoutMs',
  'evictionRunIntervalMs',
  'startQueueTimeoutMs',
  'closeDrainMs'
];
const BOOLEAN_SETTINGS = [
  'workloadIdentityAwsUseOutboundToken',
  'failOnTruncate',
  'allowStageBinding',
  'purge',
  'waitForLoad'
];
const NUMBER_SETTINGS = [
  'statementTimeoutS',
  'cancelGraceS',
  'loginTimeoutS',
  'loadTimeoutS',
  'loadPollIntervalMs',
  'closeCancelMs',
  'maxRows',
  'retries',
  'chunkSize',
  'maxBatchRows',
  'arrayBindingThreshold',
  'maxLoadBytes',
  'max',
  'min',
  'acquireTimeoutMs',
  'idleTimeoutMs',
  'evictionRunIntervalMs',
  'startQueueTimeoutMs',
  'closeDrainMs'
];
const STRING_SETTINGS = EDITOR_SETTINGS.filter((field) =>
  !BOOLEAN_SETTINGS.includes(field) && !NUMBER_SETTINGS.includes(field) && field !== 'sessionParameters');

function sameSessionParameters(left, right) {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const leftEntries = Object.entries(left).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey));
  const rightEntries = Object.entries(right).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey));
  return leftEntries.length === rightEntries.length &&
    leftEntries.every(([key, value], index) => key === rightEntries[index][0] && Object.is(value, rightEntries[index][1]));
}

function matchesDeployedSettings(settings, deployedSettings) {
  if (!deployedSettings) return false;
  return EDITOR_SETTINGS.every((field) => field === 'sessionParameters'
    ? sameSessionParameters(settings[field], deployedSettings[field])
    : Object.is(settings[field], deployedSettings[field]));
}

async function createEditorTestConfig(configNode, body) {
  const draft = body?.config;
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    throw new kit.PublicError(400, 'Editor connection settings are required', { code: 'SNOWFLAKE_TEST_CONFIG_REQUIRED' });
  }

  for (const field of EDITOR_SETTINGS) {
    if (!Object.hasOwn(draft, field)) {
      throw new kit.PublicError(400, `Missing editor setting: ${field}`, { code: 'SNOWFLAKE_TEST_CONFIG_INCOMPLETE' });
    }
  }
  const settings = {};
  for (const field of STRING_SETTINGS) {
    if (typeof draft[field] !== 'string') {
      throw new kit.PublicError(400, `Invalid Snowflake setting: ${field}`, { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
    }
    settings[field] = draft[field];
  }
  for (const field of BOOLEAN_SETTINGS) {
    if (typeof draft[field] !== 'boolean') {
      throw new kit.PublicError(400, `Invalid Snowflake setting: ${field}`, { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
    }
    settings[field] = draft[field];
  }
  for (const field of NUMBER_SETTINGS) {
    if ((typeof draft[field] !== 'string' && typeof draft[field] !== 'number') ||
        (typeof draft[field] === 'string' && !draft[field].trim()) || !Number.isFinite(Number(draft[field]))) {
      throw new kit.PublicError(400, `Invalid Snowflake setting: ${field}`, { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
    }
    settings[field] = Number(draft[field]);
  }
  settings.sessionParameters = draft.sessionParameters;
  if (typeof settings.sessionParameters !== 'string' &&
      (!settings.sessionParameters || typeof settings.sessionParameters !== 'object' || Array.isArray(settings.sessionParameters))) {
    throw new kit.PublicError(400, 'Invalid Snowflake setting: sessionParameters', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  if (settings.loginTimeoutS < 1 || settings.loginTimeoutS > 3600) {
    throw new kit.PublicError(400, 'Invalid login timeout', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  if (!settings.account.trim() || !settings.username.trim()) {
    throw new kit.PublicError(400, 'Account and username are required', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  if (!['keypair', 'workloadIdentity'].includes(settings.authMethod)) {
    throw new kit.PublicError(400, 'Invalid authentication method', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  if (!['credentials', 'file', 'env'].includes(settings.keySource)) {
    throw new kit.PublicError(400, 'Invalid private key source', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  if (!['AWS', 'AZURE', 'GCP'].includes(settings.workloadIdentityProvider)) {
    throw new kit.PublicError(400, 'Invalid Workload Identity provider', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  settings.account = normalizeAccount(settings.account);
  if (!settings.account) {
    throw new kit.PublicError(400, 'Account is required', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  try {
    settings.sessionParameters = normalizeSessionParameters(settings.sessionParameters);
  } catch (error) {
    throw new kit.PublicError(400, error.message, { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }

  const credentials = body.credentials ?? {};
  if (typeof credentials !== 'object' || Array.isArray(credentials)) {
    throw new kit.PublicError(400, 'Invalid connection test credentials', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  if ((credentials.privateKey !== undefined && typeof credentials.privateKey !== 'string') ||
      (credentials.passphrase !== undefined && typeof credentials.passphrase !== 'string')) {
    throw new kit.PublicError(400, 'Invalid connection test credentials', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  const maskedPrivateKey = credentials.privateKey === '__PWRD__';
  const rawPassphrase = credentials.passphrase || '';
  const submittedPrivateKey = maskedPrivateKey ? '' : credentials.privateKey || '';
  const submittedPassphrase = rawPassphrase === '__PWRD__' ? '' : rawPassphrase;
  const passphraseChanged = Boolean(rawPassphrase && rawPassphrase !== '__PWRD__');
  const settingsUnchanged = matchesDeployedSettings(settings, configNode?.settings);
  const redactText = (value) => {
    let message = String(value ?? '');
    for (const secret of [submittedPrivateKey, submittedPassphrase]) {
      if (secret) message = message.replaceAll(secret, '[REDACTED]');
    }
    return message;
  };

  let privateKey;
  let fingerprint = null;
  if (settings.authMethod === 'keypair') {
    let resolved;
    try {
      if (submittedPrivateKey.trim()) {
        resolved = await resolvePrivateKey({
          keySource: 'credentials',
          privateKey: submittedPrivateKey,
          passphrase: submittedPassphrase
        });
      } else if (maskedPrivateKey) {
        const deployedPrivateKey = configNode?.connectionOptions?.privateKey;
        if (typeof deployedPrivateKey !== 'string' || !deployedPrivateKey) {
          throw new kit.PublicError(422, 'No deployed private key is available; enter the private key to test this configuration.', {
            code: 'SNOWFLAKE_KEY_MISSING'
          });
        }
        if (!settingsUnchanged) {
          throw new kit.PublicError(422, 'Connection settings changed since deploy; enter the private key to test these values.', {
            code: 'SNOWFLAKE_KEY_INPUT_REQUIRED'
          });
        }
        if (passphraseChanged) {
          throw new kit.PublicError(422, 'Passphrase changed; enter the private key to test the edited credentials.', {
            code: 'SNOWFLAKE_KEY_INPUT_REQUIRED'
          });
        }
        resolved = await resolvePrivateKey({ keySource: 'credentials', privateKey: deployedPrivateKey });
      } else {
        resolved = await resolvePrivateKey({
          keySource: settings.keySource,
          privateKeyPath: settings.privateKeyPath,
          privateKeyEnv: settings.privateKeyEnv,
          passphrase: submittedPassphrase
        });
      }
    } catch (error) {
      throw new kit.PublicError(422, redactText(error.message), { code: error.code || 'SNOWFLAKE_TEST_FAILED' });
    }
    privateKey = resolved.privateKey;
    fingerprint = resolved.fingerprint;
  }

  return {
    settings,
    connectionOptions: buildConnectionOptions(settings, privateKey),
    fingerprint,
    redactText
  };
}

// Opens a dedicated, time-bounded connection for the editor "Test connection" button.
// kit.PublicError accepts only 4xx statuses: 408 marks a timeout, 422 an upstream Snowflake rejection.
async function runConnectionTest(snowflake, configNode, options = {}) {
  const loginTimeoutMs = options.loginTimeoutMs ?? Math.max(1, Number(configNode.settings?.loginTimeoutS) || 30) * 1000;
  const queryTimeoutMs = options.queryTimeoutMs ?? 35000;
  const connection = snowflake.createConnection(configNode.connectionOptions);
  let connected = false;
  try {
    // SDK 3.4.1 reports some login failures only through the callback.
    await kit.withTimeout(new Promise((resolve, reject) => {
      connection.connect((error) => error ? reject(error) : resolve());
    }), loginTimeoutMs, { code: 'SNOWFLAKE_TEST_TIMEOUT' });
    connected = true;
    const rows = await kit.withTimeout(new Promise((resolve, reject) => {
      connection.execute({
        sqlText: TEST_SQL,
        parameters: { ...(configNode.settings?.sessionParameters || {}), MULTI_STATEMENT_COUNT: 1, STATEMENT_TIMEOUT_IN_SECONDS: 30 },
        complete: (error, _statement, result) => error ? reject(error) : resolve(result || [])
      });
    }), queryTimeoutMs, { code: 'SNOWFLAKE_TEST_TIMEOUT' });
    const result = rows[0] || {};
    return {
      success: true,
      user: result.CURRENT_USER,
      role: result.CURRENT_ROLE,
      warehouse: result.CURRENT_WAREHOUSE,
      fingerprint: configNode.fingerprint || null
    };
  } catch (error) {
    if (error?.code === 'SNOWFLAKE_TEST_TIMEOUT') {
      throw new kit.PublicError(408, connected ? 'Snowflake test query timed out' : 'Snowflake login timed out', { code: 'SNOWFLAKE_TEST_TIMEOUT' });
    }
    const raw = error?.message || 'Snowflake connection test failed';
    const message = configNode.redactText ? configNode.redactText(raw) : 'Snowflake connection test failed';
    throw new kit.PublicError(422, message || 'Snowflake connection test failed', { code: 'SNOWFLAKE_TEST_FAILED' });
  } finally {
    await kit.withTimeout(new Promise((resolve) => connection.destroy(() => resolve())), 5000).catch(() => {});
  }
}

module.exports = { createEditorTestConfig, runConnectionTest };
