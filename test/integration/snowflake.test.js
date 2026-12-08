'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const snowflake = require('snowflake-sdk');
snowflake.configure({ logLevel: 'ERROR', disableOCSPChecks: false });

const required = ['SNOWFLAKE_TEST_ACCOUNT', 'SNOWFLAKE_TEST_USER', 'SNOWFLAKE_TEST_PRIVATE_KEY', 'SNOWFLAKE_TEST_WAREHOUSE'];
const enabled = required.every((name) => process.env[name]);

test('connects with key-pair auth and returns query metadata', { skip: !enabled && 'Snowflake integration credentials are not configured' }, async () => {
  const connection = snowflake.createConnection({
    account: process.env.SNOWFLAKE_TEST_ACCOUNT,
    username: process.env.SNOWFLAKE_TEST_USER,
    privateKey: process.env.SNOWFLAKE_TEST_PRIVATE_KEY,
    authenticator: 'SNOWFLAKE_JWT',
    warehouse: process.env.SNOWFLAKE_TEST_WAREHOUSE,
    database: process.env.SNOWFLAKE_TEST_DATABASE,
    schema: process.env.SNOWFLAKE_TEST_SCHEMA
  });
  try {
    await new Promise((resolve, reject) => connection.connect((error) => error ? reject(error) : resolve()));
    const statement = await new Promise((resolve, reject) => {
      connection.execute({ sqlText: 'SELECT CURRENT_USER()', parameters: { MULTI_STATEMENT_COUNT: 1 }, complete: (error, stmt) => error ? reject(error) : resolve(stmt) });
    });
    assert.ok(statement.getQueryId());
  } finally {
    await new Promise((resolve) => connection.destroy(() => resolve()));
  }
});