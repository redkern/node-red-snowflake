'use strict';

const { ConfigError } = require('./auth');

const MIN_SDK_RETRY_TIMEOUT_S = 300;

function loginRetryTimeoutS(loginTimeoutS) {
  const seconds = Number(loginTimeoutS);
  return Number.isFinite(seconds) && seconds > MIN_SDK_RETRY_TIMEOUT_S ? Math.ceil(seconds) : MIN_SDK_RETRY_TIMEOUT_S;
}

function buildConnectionOptions(config, privateKey) {
  const options = {
    account: config.account,
    username: config.username,
    role: config.role || undefined,
    warehouse: config.warehouse || undefined,
    database: config.database || undefined,
    schema: config.schema || undefined,
    authenticator: config.authMethod === 'workloadIdentity' ? 'WORKLOAD_IDENTITY' : 'SNOWFLAKE_JWT',
    // snowflake-sdk expects seconds and enforces a 300 s floor (0 disables retries).
    retryTimeout: loginRetryTimeoutS(config.loginTimeoutS),
    clientSessionKeepAlive: true,
    clientSessionKeepAliveHeartbeatFrequency: 3600,
    arrayBindingThreshold: config.allowStageBinding ? config.arrayBindingThreshold : Number.MAX_SAFE_INTEGER
  };
  if (privateKey) options.privateKey = privateKey;
  if (config.authMethod === 'workloadIdentity') {
    // snowflake-sdk rejects WORKLOAD_IDENTITY without an explicit provider.
    options.workloadIdentityProvider = config.workloadIdentityProvider || 'AWS';
    if (options.workloadIdentityProvider === 'AWS' && config.workloadIdentityAwsUseOutboundToken) {
      options.workloadIdentityAwsUseOutboundToken = true;
    }
  }
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
}

function createPool(snowflake, config, privateKey) {
  return snowflake.createPool(buildConnectionOptions(config, privateKey), {
    max: config.max,
    min: config.min,
    acquireTimeoutMillis: config.acquireTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    evictionRunIntervalMillis: config.evictionRunIntervalMs,
    testOnBorrow: true
  });
}

async function probePool(pool) {
  const connection = await pool.acquire();
  try {
    if (typeof connection.isValidAsync === 'function' && !(await connection.isValidAsync())) {
      throw new Error('Snowflake probe connection is invalid');
    }
  } finally {
    await pool.release(connection);
  }
}

function acquireWithTimeout(configNode, timeoutMs, signal) {
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('Snowflake acquisition cancelled'), { code: 'SNOWFLAKE_CANCELLED' }));
  const acquisition = Promise.resolve().then(() => configNode.acquire());
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    const releaseLateConnection = (connection) => {
      Promise.resolve(configNode.release(connection)).catch(() => {});
    };
    const abort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(Object.assign(new Error('Snowflake acquisition cancelled'), { code: 'SNOWFLAKE_CANCELLED' }));
    };

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(Object.assign(new Error('Timed out waiting for a Snowflake connection'), { code: 'SNOWFLAKE_POOL_TIMEOUT' }));
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener('abort', abort, { once: true });

    acquisition.then((connection) => {
      if (settled) {
        releaseLateConnection(connection);
        return;
      }
      settled = true;
      cleanup();
      resolve(connection);
    }, (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
  });
}

async function closePool(pool, timeoutMs = 5000) {
  if (!pool) return;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('Snowflake pool close timed out'), { code: 'SNOWFLAKE_CLOSE_TIMEOUT' })), timeoutMs);
    timer.unref?.();
  });
  try {
    await Promise.race([
      (async () => {
        await pool.drain();
        await pool.clear();
      })(),
      timeout
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function classifyStartupError(error) {
  if (error instanceof ConfigError || error?.code?.startsWith?.('SNOWFLAKE_KEY_')) return 'config';
  const code = String(error?.code || error?.errno || '');
  if (/390100|390144|390318|390119|AUTH|JWT/i.test(`${code} ${error?.message || ''}`)) return 'auth';
  return 'transient';
}

module.exports = { acquireWithTimeout, buildConnectionOptions, loginRetryTimeoutS, classifyStartupError, closePool, createPool, probePool };