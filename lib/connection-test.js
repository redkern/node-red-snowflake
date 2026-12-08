'use strict';

const kit = require('@redkern/node-red-kit');

const TEST_SQL = 'SELECT CURRENT_USER() AS CURRENT_USER, CURRENT_ROLE() AS CURRENT_ROLE, CURRENT_WAREHOUSE() AS CURRENT_WAREHOUSE';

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

module.exports = { runConnectionTest };
