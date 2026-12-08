'use strict';

const snowflake = require('snowflake-sdk');
const kit = require('@redkern/node-red-kit');
const { resolvePrivateKey } = require('../lib/auth');
const { normalizeAccount, normalizeSessionParameters } = require('../lib/sql');
const { buildConnectionOptions, classifyStartupError, closePool, createPool, probePool } = require('../lib/pool');

const schema = {
  account: { type: 'str', required: true },
  username: { type: 'str', required: true },
  authMethod: { type: 'enum', values: ['keypair', 'workloadIdentity'], default: 'keypair' },
  workloadIdentityProvider: { type: 'enum', values: ['AWS', 'AZURE', 'GCP'], default: 'AWS' },
  workloadIdentityAwsUseOutboundToken: { type: 'bool', default: false },
  keySource: { type: 'enum', values: ['credentials', 'file', 'env'], default: 'credentials' },
  privateKeyPath: { type: 'str', default: '' },
  privateKeyEnv: { type: 'str', default: '' },
  role: { type: 'str', default: '' },
  warehouse: { type: 'str', default: '' },
  database: { type: 'str', default: '' },
  schema: { type: 'str', default: '' },
  queryTag: { type: 'str', default: '' },
  sessionParameters: { type: 'str', default: '{}' },
  statementTimeoutS: { type: 'int', default: 300, min: 1, max: 86400 },
  cancelGraceS: { type: 'int', default: 10, min: 1, max: 300 },
  loginTimeoutS: { type: 'int', default: 30, min: 1, max: 3600 },
  loadTimeoutS: { type: 'int', default: 300, min: 1, max: 86400 },
  loadPollIntervalMs: { type: 'int', default: 5000, min: 100, max: 3600000 },
  closeCancelMs: { type: 'int', default: 5000, min: 1, max: 10000 },
  maxRows: { type: 'int', default: 10000, min: 1, max: 10000000 },
  failOnTruncate: { type: 'bool', default: false },
  retries: { type: 'int', default: 2, min: 0, max: 10 },
  bigNumbersAs: { type: 'enum', values: ['string', 'number'], default: 'string' },
  chunkSize: { type: 'int', default: 1000, min: 1, max: 100000 },
  maxBatchRows: { type: 'int', default: 10000, min: 1, max: 1000000 },
  arrayBindingThreshold: { type: 'int', default: 100000, min: 1, max: 10000000 },
  allowStageBinding: { type: 'bool', default: false },
  tmpDir: { type: 'str', default: '' },
  loadFileRoots: { type: 'str', default: '' },
  loadMode: { type: 'enum', values: ['copy', 'snowpipe'], default: 'copy' },
  loadFormat: { type: 'enum', values: ['csv', 'ndjson'], default: 'ndjson' },
  fileFormat: { type: 'str', default: '' },
  onError: { type: 'enum', values: ['abort_statement', 'continue', 'skip_file'], default: 'abort_statement' },
  purge: { type: 'bool', default: false },
  waitForLoad: { type: 'bool', default: false },
  maxLoadBytes: { type: 'int', default: 262144000, min: 1, max: 2147483647 },
  max: { type: 'int', default: 4, min: 1, max: 100 },
  min: { type: 'int', default: 0, min: 0, max: 100 },
  acquireTimeoutMs: { type: 'int', default: 30000, min: 1, max: 3600000 },
  idleTimeoutMs: { type: 'int', default: 60000, min: 1, max: 86400000 },
  evictionRunIntervalMs: { type: 'int', default: 30000, min: 1, max: 3600000 },
  startQueueTimeoutMs: { type: 'int', default: 30000, min: 1, max: 3600000 },
  closeDrainMs: { type: 'int', default: 5000, min: 1, max: 10000 }
};

module.exports = function registerConfig(RED, rk, injectedSnowflake = snowflake, metrics, testRoute) {
  function SnowflakeConfig(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const k = rk.bind(node);
    testRoute?.add(node.id, node);
    if (testRoute) k.onClose(() => testRoute.remove(node.id));
    const parsed = k.configure(config, schema);
    node.settings = parsed.ok ? parsed.value : {};
    node.settings.account = normalizeAccount(node.settings.account);
    node.pool = undefined;
    node.lastFactoryError = undefined;
    node.fingerprint = undefined;
    node.activeConnections = new Set();
    node.activeStatements = new Map();
    node.factoryWaiters = new Set();
    node.destroyedConnections = new WeakSet();
    const activeSecrets = new Set();
    node.redactText = (value) => {
      let text = String(value ?? '');
      for (const secret of activeSecrets) text = text.replaceAll(secret, '[REDACTED]');
      return text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]');
    };
    const registerSecret = (value, attempt) => {
      if (typeof value !== 'string' || value.length === 0 || activeSecrets.has(value)) return;
      activeSecrets.add(value);
      const release = k.secret(value);
      const cleanup = () => {
        release();
        activeSecrets.delete(value);
      };
      if (attempt) attempt.onClose(cleanup);
      else k.onClose(cleanup);
    };
    const updatePoolMetrics = () => {
      const pool = node.pool;
      const config = node.name || node.id;
      metrics?.set('redkern_snowflake_pool_connections', { config, state: 'in_use' }, node.activeConnections.size);
      metrics?.set('redkern_snowflake_pool_connections', { config, state: 'idle' }, Number(pool?.available || 0));
      metrics?.set('redkern_snowflake_pool_connections', { config, state: 'waiting' }, Number(pool?.pending || 0));
    };
    node.ready = Promise.resolve();

    const metricsRelease = k.metrics?.acquire();
    const serverLease = k.internalServer?.acquire(node.id, { node });
    if (serverLease) k.track(serverLease.ready, { label: 'Snowflake metrics server' });

    if (!parsed.ok) {
      node.ready = Promise.reject(new kit.ConfigError(parsed.errors));
      node.ready.catch(() => {});
      k.status('error', 'invalid config');
      return;
    }

    if (!node.settings.account || !node.settings.username || node.settings.min > node.settings.max) {
      const error = new kit.ConfigError([
        { field: 'account', code: 'INVALID_CONFIG', message: 'Account and username are required; min must not exceed max' }
      ]);
      node.ready = Promise.reject(error);
      node.ready.catch(() => {});
      k.status('error', 'invalid config');
      k.log.error(error, { key: error.code });
      return;
    }

    try {
      // snowflake-sdk has no connection-level session parameter option; these are applied per statement.
      node.settings.sessionParameters = normalizeSessionParameters(node.settings.sessionParameters);
    } catch (error) {
      const configError = new kit.ConfigError([{ field: 'sessionParameters', code: 'INVALID_SESSION_PARAMETERS', message: error.message }]);
      node.ready = Promise.reject(configError);
      node.ready.catch(() => {});
      k.status('error', 'invalid config');
      return;
    }

    if (node.settings.allowStageBinding && node.settings.authMethod === 'workloadIdentity') {
      k.log.warn('Stage binding with Workload Identity has not been validated against Snowflake', { key: 'STAGE_BINDING_UNVERIFIED' });
    }

    let secretKey = '';
    let passphrase = '';
    try {
      if (node.settings.authMethod === 'keypair') {
        secretKey = k.readSecret('privateKey');
        passphrase = k.readSecret('passphrase');
      }
      registerSecret(secretKey);
      registerSecret(passphrase);
    } catch (error) {
      node.ready = Promise.reject(error);
      node.ready.catch(() => {});
      k.status('error', 'invalid secret');
      return;
    }

    node.ready = k.onStart(async (attempt) => {
      let privateKey;
      if (node.settings.authMethod === 'keypair' && node.settings.keySource === 'credentials') {
        const resolved = await resolvePrivateKey({ keySource: 'credentials', privateKey: secretKey, passphrase });
        privateKey = resolved.privateKey;
        node.fingerprint = resolved.fingerprint;
      } else if (node.settings.authMethod === 'keypair') {
        const resolved = await resolvePrivateKey({
          keySource: node.settings.keySource,
          privateKeyPath: node.settings.privateKeyPath,
          privateKeyEnv: node.settings.privateKeyEnv,
          passphrase
        });
        privateKey = resolved.privateKey;
        node.fingerprint = resolved.fingerprint;
      }
      registerSecret(privateKey, attempt);

      const pool = createPool(injectedSnowflake, node.settings, privateKey);
      node.pool = pool;
      node.signingKey = privateKey;
      node.connectionOptions = buildConnectionOptions(node.settings, privateKey);
      // One listener per pool fans factory failures out to waiting acquires, so concurrent
      // acquires never stack listeners (MaxListenersExceededWarning) on the pool emitter.
      pool.on?.('factoryCreateError', (error) => {
        node.lastFactoryError = error;
        const waiters = [...node.factoryWaiters];
        node.factoryWaiters.clear();
        for (const reject of waiters) reject(error);
      });
      attempt.onClose(async () => {
        const cancellationDeadline = Date.now() + node.settings.closeCancelMs;
        for (const [statement, connection] of node.activeStatements) {
          if (Date.now() >= cancellationDeadline) break;
          try {
            await new Promise((resolve, reject) => statement.cancel((error) => error ? reject(error) : resolve()));
          } catch (error) {
            k.log.warn(`Statement cancellation failed during close: ${error.message}`, { key: 'SNOWFLAKE_CANCEL_FAILED' });
            await node.release(connection, true).catch(() => {});
          }
        }
        await closePool(pool, node.settings.closeDrainMs);
      }, {
        force: () => {
          for (const connection of node.activeConnections) void node.release(connection, true).catch(() => {});
          void pool.clear?.();
        }
      });
      await probePool(pool);
      updatePoolMetrics();
    }, { classify: classifyStartupError });

    node.acquire = async () => {
      await node.ready;
      const pool = node.pool;
      if (!pool) throw node.lastFactoryError || Object.assign(new Error('Snowflake pool is not ready'), { code: 'SNOWFLAKE_POOL_NOT_READY' });
      if (node.lastFactoryError) {
        const error = node.lastFactoryError;
        node.lastFactoryError = undefined;
        throw error;
      }
      let rejectOnFactoryError;
      const factoryError = new Promise((_, reject) => {
        rejectOnFactoryError = reject;
        node.factoryWaiters.add(reject);
      });
      factoryError.catch(() => {});
      const acquisition = pool.acquire();
      updatePoolMetrics();
      try {
        const connection = await Promise.race([acquisition, factoryError]);
        node.activeConnections.add(connection);
        node.lastFactoryError = undefined;
        updatePoolMetrics();
        return connection;
      } catch (error) {
        acquisition.then((connection) => pool.release(connection), () => {});
        updatePoolMetrics();
        throw error;
      } finally {
        node.factoryWaiters.delete(rejectOnFactoryError);
      }
    };
    node.release = async (connection, destroy = false) => {
      node.activeConnections.delete(connection);
      try {
        if (node.destroyedConnections.has(connection)) return;
        if (destroy) {
          node.destroyedConnections.add(connection);
          return await node.pool.destroy(connection);
        }
        return await node.pool.release(connection);
      } finally {
        updatePoolMetrics();
      }
    };
    void metricsRelease;
  }

  RED.nodes.registerType('redkern-snowflake-config', SnowflakeConfig, {
    credentials: { privateKey: { type: 'password' }, passphrase: { type: 'password' } }
  });
};