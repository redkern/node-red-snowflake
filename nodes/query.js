'use strict';

const kit = require('@redkern/node-red-kit');
const { firstKeyword, isRetryableRead, isSingleStatement } = require('../lib/sql');
const { codedError, createChunkCollector, executeWithLimit, makeQueryTag, normalizeRows } = require('../lib/query');
const { acquireWithTimeout } = require('../lib/pool');

const schema = {
  sql: { type: 'str', default: '' },
  allowMsgSql: { type: 'bool', default: false },
  legacyMsgFields: { type: 'bool', default: false },
  errorMode: { type: 'enum', values: ['output', 'catch', 'legacy'], default: 'output' },
  maxRows: { type: 'int', default: 10000, min: 1, max: 10000000 },
  failOnTruncate: { type: 'bool' },
  resultMode: { type: 'enum', values: ['array', 'chunks'], default: 'array' },
  chunkSize: { type: 'int', default: 1000, min: 1, max: 100000 },
  bigNumbersAs: { type: 'enum', values: ['string', 'number'], default: 'string' },
  statementTimeoutS: { type: 'int', default: 300, min: 1, max: 86400 },
  cancelGraceS: { type: 'int', default: 10, min: 1, max: 300 },
  retries: { type: 'int', default: 2, min: 0, max: 10 }
};

function publicError(error, snowflakeConfig) {
  const message = snowflakeConfig?.redactText ? snowflakeConfig.redactText(error?.message || 'Snowflake query failed') : error?.message || 'Snowflake query failed';
  const result = new Error(message);
  // snowflake-sdk uses numeric codes for client/network errors (e.g. 401001); keep codes as strings.
  result.code = error?.code === undefined || error?.code === null || error?.code === '' ? 'SNOWFLAKE_QUERY_ERROR' : String(error.code);
  return result;
}

function makeErrorMessage(msg, error) {
  const errorMsg = { ...msg };
  errorMsg.error = {
    message: error.message,
    source: { id: error.nodeId, type: 'redkern-snowflake-query', name: error.nodeName, count: 1 },
    code: error.code || 'SNOWFLAKE_QUERY_ERROR'
  };
  return errorMsg;
}

function resolveBinds(RED, node, config, msg) {
  if (config.bindsType && config.bindsType !== 'none') {
    return RED.util.evaluateNodeProperty(config.binds, config.bindsType, node, msg);
  }
  return msg.binds === undefined ? [] : msg.binds;
}

function validateBinds(binds, sql, config, defaults) {
  if (binds === undefined) return [];
  if (!Array.isArray(binds)) throw codedError('SNOWFLAKE_BINDS_INVALID', 'Binds must be an array');
  if (!binds.length || !Array.isArray(binds[0])) return binds;
  if (firstKeyword(sql) !== 'INSERT') throw codedError('SNOWFLAKE_ARRAY_BINDING_UNSUPPORTED', 'Array binds are supported only for INSERT statements');
  const maxBatchRows = defaults.maxBatchRows || 10000;
  if (binds.length > maxBatchRows) throw codedError('SNOWFLAKE_BATCH_TOO_LARGE', `Batch exceeds maxBatchRows (${maxBatchRows})`);
  const values = binds.length * binds[0].length;
  const threshold = defaults.arrayBindingThreshold || 100000;
  if (values > threshold && !defaults.allowStageBinding) {
    throw codedError('SNOWFLAKE_BATCH_TOO_LARGE', 'Batch exceeds arrayBindingThreshold; enable stage binding or use the load node');
  }
  if (binds.some((row) => !Array.isArray(row) || row.length !== binds[0].length)) {
    throw codedError('SNOWFLAKE_BINDS_INVALID', 'Array bind rows must have the same number of values');
  }
  return binds;
}

function flowName(RED, node) {
  const tab = RED.nodes.getNode(node.z);
  return tab?.label || tab?.name || '';
}

module.exports = function registerQuery(RED, rk, injectedKit = kit, metrics) {
  function SnowflakeQuery(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const k = rk.bind(node);
    const parsed = k.configure(config, schema);
    const settings = parsed.ok ? parsed.value : {};
    const snowflakeConfig = RED.nodes.getNode(config.snowflakeConfig);
    let activeCount = 0;
    let lastCompletion = Date.now();

    if (!parsed.ok) {
      k.status('error', 'invalid config');
    }
    if (!snowflakeConfig) {
      k.status('error', 'missing config');
    }
    if (settings.allowMsgSql) {
      k.log.warn('Dynamic SQL from msg.sqlText is enabled for this query node', { key: 'DYNAMIC_SQL_ENABLED' });
    }

    const legacy = settings.legacyMsgFields;
    const errorMode = settings.errorMode || 'output';
    const maxRows = legacy && !config.maxRows
      ? Infinity
      : Number(config.maxRows) || snowflakeConfig?.settings?.maxRows || settings.maxRows;
    const maxRowsLimit = Number.isFinite(maxRows) ? maxRows : 1000000000;

    async function handle(msg, send) {
      if (!parsed.ok) throw new kit.ConfigError(parsed.errors);
      if (!snowflakeConfig) throw codedError('SNOWFLAKE_CONFIG_MISSING', 'Snowflake config node is missing');

      const startedAt = new Date();
      const timings = { startTime: startedAt };
      let sql = settings.sql;
      if (!sql && settings.allowMsgSql) sql = msg.sqlText;
      if (typeof sql !== 'string' || !sql.trim()) {
        if (legacy) {
          msg.payload = null;
          node.error('No SQL provided in msg.sqlText', msg);
          send(msg);
          return;
        }
        throw codedError('SNOWFLAKE_SQL_REQUIRED', 'SQL is required');
      }
      if (!isSingleStatement(sql)) throw codedError('SNOWFLAKE_MULTIPLE_STATEMENTS', 'Only one SQL statement is allowed');

      const binds = validateBinds(resolveBinds(RED, node, config, msg), sql, config, snowflakeConfig.settings);
      const chunkMode = settings.resultMode === 'chunks';
      if (chunkMode && (legacy || errorMode === 'legacy')) {
        throw codedError('SNOWFLAKE_CHUNKS_LEGACY_UNSUPPORTED', 'Chunk mode cannot be used with legacy message or error modes');
      }
      const flow = flowName(RED, node);
      const tag = makeQueryTag(snowflakeConfig.settings.queryTag, flow, node.name || node.id);
      const timeoutS = Number(config.statementTimeoutS || snowflakeConfig.settings.statementTimeoutS || settings.statementTimeoutS || 300);
      const graceS = Number(config.cancelGraceS || snowflakeConfig.settings.cancelGraceS || settings.cancelGraceS || 10);
      const retries = config.retries === '' || config.retries === undefined || config.retries === null
        ? snowflakeConfig.settings.retries ?? settings.retries
        : Number(config.retries);
      const submittedRead = isRetryableRead(sql);
      let execStarted;
      let lastAttempt = 0;
      let lastPoolWaitMs = 0;
      let queryResult;
      let chunksSent = 0;
      let activeQueryId = null;
      const chunkSize = Number(config.chunkSize) || snowflakeConfig.settings.chunkSize || settings.chunkSize;
      const chunkCollector = chunkMode ? createChunkCollector(chunkSize, (chunkRows, chunk) => {
        const chunkMsg = { ...msg, payload: chunkRows };
        chunkMsg.redkern = {
          ...(msg.redkern || {}),
          snowflake: {
            queryId: activeQueryId,
            rowCount: chunkRows.length,
            truncated: false,
            poolWaitMs: lastPoolWaitMs,
            execMs: execStarted ? Date.now() - execStarted : 0,
            totalMs: Date.now() - startedAt.getTime(),
            attempt: lastAttempt,
            chunk
          }
        };
        send(errorMode === 'output' ? [chunkMsg, null] : chunkMsg);
        chunksSent += 1;
      }) : null;

      try {
        queryResult = await injectedKit.retry(async ({ attempt, signal }) => {
          lastAttempt = attempt;
          const poolStarted = Date.now();
          k.status('starting', `waiting pool ${activeCount}`);
          const connection = await acquireWithTimeout(snowflakeConfig, snowflakeConfig.settings.acquireTimeoutMs, signal);
          lastPoolWaitMs = Date.now() - poolStarted;
          metrics?.observe('redkern_snowflake_pool_wait_seconds', { node: node.name || node.id }, lastPoolWaitMs / 1000);
          timings.poolAcquiredTime = new Date();
          execStarted = Date.now();
          let destroyConnection = false;
          try {
            return await executeWithLimit(connection, {
              sql,
              binds: binds || [],
              maxRows: maxRowsLimit,
              failOnTruncate: settings.failOnTruncate ?? snowflakeConfig.settings.failOnTruncate ?? false,
              timeoutMs: (timeoutS + graceS) * 1000,
              signal,
              fetchAsString: legacy ? undefined : ['Number'],
              collectRows: !chunkMode,
              onRow: chunkMode ? (row, _index, statement) => {
                activeQueryId = statement?.getQueryId?.() || activeQueryId;
                chunkCollector.push(normalizeRows([row], statement, config.bigNumbersAs || snowflakeConfig.settings.bigNumbersAs || settings.bigNumbersAs)[0]);
              } : undefined,
              onStatement: (statement) => snowflakeConfig.activeStatements.set(statement, connection),
              onSettled: (statement) => snowflakeConfig.activeStatements.delete(statement),
              parameters: {
                ...(snowflakeConfig.settings.sessionParameters || {}),
                MULTI_STATEMENT_COUNT: 1,
                STATEMENT_TIMEOUT_IN_SECONDS: timeoutS,
                QUERY_TAG: tag
              },
              onCancelError: (error, queryId) => {
                destroyConnection = true;
                k.log.warn(`Snowflake statement cancellation failed${queryId ? ` (queryId ${queryId})` : ''}: ${error.message}`, { key: 'SNOWFLAKE_CANCEL_FAILED' });
              }
            });
          } catch (error) {
            destroyConnection ||= error.cancelFailed === true;
            throw Object.assign(error, { querySubmitted: true });
          } finally {
            await snowflakeConfig.release(connection, destroyConnection);
          }
        }, {
          attempts: Math.max(1, retries + 1),
          backoff: injectedKit.backoff({ initial: 250, max: 5000, jitter: 'full' }),
          signal: k.signal,
          retryOn: (error) => injectedKit.classifyError(error) === 'transient' &&
            (!error.querySubmitted || submittedRead) && (!chunkMode || chunksSent === 0)
        });

        timings.queryEndTime = new Date();
        timings.endTime = timings.queryEndTime;
        timings.poolWaitMs = lastPoolWaitMs;
        timings.queryExecMs = timings.queryEndTime.getTime() - execStarted;
        timings.totalMs = timings.endTime.getTime() - startedAt.getTime();
        if (chunkMode) chunkCollector.finish();
        const rows = legacy ? queryResult.rows : chunkMode ? [] : normalizeRows(queryResult.rows, queryResult.statement, config.bigNumbersAs || snowflakeConfig.settings.bigNumbersAs || settings.bigNumbersAs);
        const rowCount = queryResult.rowCount ?? rows.length;
        metrics?.observe('redkern_snowflake_exec_seconds', { node: node.name || node.id }, timings.queryExecMs / 1000);
        metrics?.inc('redkern_snowflake_queries_total', { node: node.name || node.id, outcome: queryResult.truncated ? 'truncated' : 'ok' });
        metrics?.inc('redkern_snowflake_rows_total', { node: node.name || node.id }, rowCount);
        const queryId = queryResult.queryId || queryResult.statement?.getQueryId?.() || null;
        activeQueryId = queryId;
        if (legacy) {
          msg.results = rows;
          msg.snoflakeTimings = timings;
          msg.snoflakeMeta = {
            success: true,
            rowCount: rows.length,
            sqlPreview: sql.slice(0, 100),
            error: null
          };
        } else {
          msg.payload = rows;
        }
        msg.redkern = msg.redkern || {};
        msg.redkern.snowflake = {
          queryId,
          rowCount,
          truncated: queryResult.truncated,
          poolWaitMs: lastPoolWaitMs,
          execMs: timings.queryExecMs,
          totalMs: timings.totalMs,
          attempt: lastAttempt
        };
        if (queryResult.truncated) k.status('warn', 'truncated');
        else k.status('ok', 'ok');
        lastCompletion = Date.now();
        if (!chunkMode) {
          send(msg);
        }
      } catch (cause) {
        const error = publicError(cause, snowflakeConfig);
        const queryId = cause.queryId || null;
        k.log.error(`Snowflake query failed${queryId ? ` (queryId ${queryId})` : ''}: ${error.message}`, { key: error.code });
        metrics?.inc('redkern_snowflake_queries_total', { node: node.name || node.id, outcome: error.code === 'SNOWFLAKE_STATEMENT_TIMEOUT' ? 'timeout' : error.code === 'SNOWFLAKE_CANCELLED' ? 'cancelled' : 'error' });
        if (error.code.startsWith('SNOWFLAKE_')) metrics?.inc('redkern_snowflake_errors_total', { node: node.name || node.id, code: error.code });
        timings.endTime = new Date();
        timings.totalMs = timings.endTime.getTime() - startedAt.getTime();
        timings.poolWaitMs = lastPoolWaitMs;
        timings.queryExecMs = execStarted ? Date.now() - execStarted : 0;
        if (legacy) {
          msg.results = [];
          msg.error = error.message;
          timings.poolAcquiredTime = timings.poolAcquiredTime || null;
          timings.queryEndTime = null;
          timings.endTime = timings.endTime || new Date();
          msg.snoflakeTimings = timings;
          msg.snoflakeMeta = {
            success: false,
            rowCount: 0,
            sqlPreview: sql.slice(0, 100),
            error: error.message
          };
          msg.redkern = msg.redkern || {};
          msg.redkern.snowflake = {
            queryId,
            rowCount: 0,
            truncated: false,
            poolWaitMs: lastPoolWaitMs,
            execMs: timings.queryExecMs,
            totalMs: timings.totalMs,
            attempt: lastAttempt
          };
          node.error(error.message, msg);
          send(msg);
          return;
        }
        if (errorMode === 'output') {
          error.nodeId = node.id;
          error.nodeName = node.name;
          const errorMsg = makeErrorMessage(msg, error);
          errorMsg.redkern = errorMsg.redkern || {};
          errorMsg.redkern.snowflake = { queryId: cause.queryId || null, code: error.code };
          if (chunkMode && chunksSent > 0) {
            errorMsg.redkern.snowflake.chunk = { index: chunksSent - 1, last: false };
          }
          k.status('error', error.code);
          send([null, errorMsg]);
          return;
        }
        k.status('error', error.code);
        throw error;
      }
    }

    k.onInput(async (msg, send) => {
      activeCount += 1;
      k.status('ok', `running ${activeCount}`);
      try {
        if (snowflakeConfig?.ready) {
          await injectedKit.withTimeout(snowflakeConfig.ready, snowflakeConfig.settings.startQueueTimeoutMs || 30000, {
            signal: k.signal,
            code: 'SNOWFLAKE_START_QUEUE_TIMEOUT'
          });
        }
        await handle(msg, send);
      } catch (cause) {
        const error = publicError(cause, snowflakeConfig);
        if (errorMode === 'output') {
          error.nodeId = node.id;
          error.nodeName = node.name;
          send([null, makeErrorMessage(msg, error)]);
          return;
        }
        if (errorMode === 'legacy') {
          msg.results = [];
          msg.error = error.message;
          msg.snoflakeMeta = { success: false, rowCount: 0, sqlPreview: '', error: error.message };
          msg.redkern = msg.redkern || {};
          msg.redkern.snowflake = { queryId: null, rowCount: 0, truncated: false, attempt: 0 };
          node.error(error.message, msg);
          send(msg);
          return;
        }
        throw error;
      } finally {
        activeCount -= 1;
        if (activeCount === 0) {
          const perMinute = Math.max(1, Math.round(60000 / Math.max(1, Date.now() - lastCompletion)));
          k.status('ok', `${perMinute}/min`);
        }
      }
    }, {
      concurrency: snowflakeConfig?.settings?.max || 4,
      maxQueue: 1000
    });

  }

  RED.nodes.registerType('redkern-snowflake-query', SnowflakeQuery);
};

module.exports.makeErrorMessage = makeErrorMessage;
module.exports.resolveBinds = resolveBinds;
module.exports.validateBinds = validateBinds;