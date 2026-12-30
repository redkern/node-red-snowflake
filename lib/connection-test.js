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
  'sessionParameters',
  'loginTimeoutS'
];
const STRING_SETTINGS = EDITOR_SETTINGS.filter((field) =>
  !['workloadIdentityAwsUseOutboundToken', 'sessionParameters', 'loginTimeoutS'].includes(field));

async function createEditorTestConfig(configNode, body) {
  const draft = body?.config;
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    throw new kit.PublicError(400, 'Editor connection settings are required', { code: 'SNOWFLAKE_TEST_CONFIG_REQUIRED' });
  }

  const settings = {
    account: '',
    username: '',
    authMethod: 'keypair',
    keySource: 'credentials',
    workloadIdentityProvider: 'AWS',
    workloadIdentityAwsUseOutboundToken: false,
    privateKeyPath: '',
    privateKeyEnv: '',
    role: '',
    warehouse: '',
    database: '',
    schema: '',
    sessionParameters: '{}',
    loginTimeoutS: 30,
    ...configNode?.settings
  };
  for (const field of EDITOR_SETTINGS) {
    if (Object.hasOwn(draft, field)) settings[field] = draft[field];
  }
  for (const field of STRING_SETTINGS) {
    if (typeof settings[field] !== 'string') {
      throw new kit.PublicError(400, `Invalid Snowflake setting: ${field}`, { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
    }
  }
  if (typeof settings.workloadIdentityAwsUseOutboundToken !== 'boolean') {
    throw new kit.PublicError(400, 'Invalid AWS outbound token setting', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  if ((typeof settings.loginTimeoutS !== 'string' && typeof settings.loginTimeoutS !== 'number') ||
      !Number.isFinite(Number(settings.loginTimeoutS)) || Number(settings.loginTimeoutS) < 1 || Number(settings.loginTimeoutS) > 3600) {
    throw new kit.PublicError(400, 'Invalid login timeout', { code: 'SNOWFLAKE_TEST_CONFIG_INVALID' });
  }
  settings.loginTimeoutS = Number(settings.loginTimeoutS);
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
  const submittedPrivateKey = credentials.privateKey || '';
  const submittedPassphrase = credentials.passphrase || '';
  const reusedDeployedKey = configNode?.connectionOptions?.privateKey;
  const deployedSettings = configNode?.settings;
  const sameKeySource = deployedSettings &&
    settings.authMethod === deployedSettings.authMethod &&
    settings.keySource === deployedSettings.keySource &&
    (settings.keySource === 'credentials' ||
      (settings.keySource === 'file' && settings.privateKeyPath === deployedSettings.privateKeyPath) ||
      (settings.keySource === 'env' && settings.privateKeyEnv === deployedSettings.privateKeyEnv));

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
      } else if (reusedDeployedKey && sameKeySource) {
        resolved = await resolvePrivateKey({ keySource: 'credentials', privateKey: reusedDeployedKey });
      } else {
        resolved = await resolvePrivateKey({
          keySource: settings.keySource,
          privateKeyPath: settings.privateKeyPath,
          privateKeyEnv: settings.privateKeyEnv,
          passphrase: submittedPassphrase
        });
      }
    } catch (error) {
      let message = configNode?.redactText ? configNode.redactText(error.message) : error.message;
      for (const secret of [submittedPrivateKey, submittedPassphrase, reusedDeployedKey]) {
        if (typeof secret === 'string' && secret) message = message.replaceAll(secret, '[REDACTED]');
      }
      throw new kit.PublicError(422, message, { code: error.code || 'SNOWFLAKE_TEST_FAILED' });
    }
    privateKey = resolved.privateKey;
    fingerprint = resolved.fingerprint;
  }

  const redactText = (value) => {
    let message = configNode?.redactText ? configNode.redactText(value) : String(value ?? '');
    for (const secret of [submittedPrivateKey, submittedPassphrase, reusedDeployedKey]) {
      if (typeof secret === 'string' && secret) message = message.replaceAll(secret, '[REDACTED]');
    }
    return message;
  };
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
