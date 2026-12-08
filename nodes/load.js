'use strict';

const kit = require('@redkern/node-red-kit');
const { randomUUID } = require('node:crypto');
const { executeWithLimit, codedError } = require('../lib/query');
const { acquireWithTimeout } = require('../lib/pool');
const { classifyError } = require('@redkern/node-red-kit');
const {
  buildFileFormat,
  createLoadFile,
  createSnowflakeJwt,
  quoteSql,
  removeLoadFile,
  validateIdentifier
} = require('../lib/load');

const schema = {
  mode: { type: 'enum', values: ['copy', 'snowpipe'], default: 'copy' },
  format: { type: 'enum', values: ['csv', 'ndjson'], default: 'ndjson' },
  inputKind: { type: 'enum', values: ['data', 'file'], default: 'data' },
  payloadType: { type: 'str', default: 'msg' },
  payload: { type: 'str', default: 'payload' },
  stage: { type: 'str', default: '' },
  table: { type: 'str', default: '' },
  pipe: { type: 'str', default: '' },
  fileFormat: { type: 'str', default: '' },
  onError: { type: 'enum', values: ['abort_statement', 'continue', 'skip_file'], default: 'abort_statement' },
  purge: { type: 'bool' },
  waitForLoad: { type: 'bool' },
  loadTimeoutS: { type: 'int', default: 300, min: 1, max: 86400 },
  statementTimeoutS: { type: 'int', default: 300, min: 1, max: 86400 },
  retries: { type: 'int', default: 2, min: 0, max: 10 },
  maxLoadBytes: { type: 'int', default: 262144000, min: 1, max: 2147483647 },
  errorMode: { type: 'enum', values: ['output', 'catch'], default: 'output' }
};

function responseValue(row, ...keys) {
  for (const key of keys) {
    const actual = Object.keys(row || {}).find((item) => item.toLowerCase() === key.toLowerCase());
    if (actual) return row[actual];
  }
  return undefined;
}

module.exports = function registerLoad(RED, rk, injectedKit = kit, metrics) {
  function SnowflakeLoad(config) {
    RED.nodes.createNode(this, config);
    const node = this;
    const k = rk.bind(node);
    const parsed = k.configure(config, schema);
    const settings = parsed.ok ? parsed.value : {};
    const snowflakeConfig = RED.nodes.getNode(config.snowflakeConfig);
    let activeCount = 0;

    if (!parsed.ok) k.status('error', 'invalid config');
    if (!snowflakeConfig) k.status('error', 'missing config');

    async function load(msg, send) {
      if (!parsed.ok) throw new kit.ConfigError(parsed.errors);
      if (!snowflakeConfig) throw codedError('SNOWFLAKE_CONFIG_MISSING', 'Snowflake config node is missing');
      const started = Date.now();
      const payload = RED.util.evaluateNodeProperty(settings.payload, settings.payloadType, node, msg);
      const stage = validateIdentifier(config.stage, 'stage', true);
      const mode = config.mode || snowflakeConfig.settings.loadMode || settings.mode;
      const format = config.format || snowflakeConfig.settings.loadFormat || settings.format;
      const table = mode === 'copy' ? validateIdentifier(config.table, 'table') : '';
      const pipe = mode === 'snowpipe' ? validateIdentifier(config.pipe, 'pipe') : '';
      if (mode === 'snowpipe' && snowflakeConfig.settings.authMethod !== 'keypair') {
        throw codedError('SNOWFLAKE_AUTH_REQUIRED', 'Snowpipe REST is available only with key-pair authentication');
      }
      const fileFormat = buildFileFormat(config.fileFormat || snowflakeConfig.settings.fileFormat || settings.fileFormat, format);
      const file = await createLoadFile(payload, format, snowflakeConfig.settings.tmpDir, node.id, k.signal, {
        inputKind: settings.inputKind,
        fileRoots: snowflakeConfig.settings.loadFileRoots
      });
      const loadTimeoutS = Number(config.loadTimeoutS) || snowflakeConfig.settings.loadTimeoutS || settings.loadTimeoutS;
      const loadDeadline = Date.now() + loadTimeoutS * 1000;
      const snowpipeRequestId = randomUUID();
      let attemptNumber = 0;
      try {
        const maxLoadBytes = Number(config.maxLoadBytes) || snowflakeConfig.settings.maxLoadBytes || settings.maxLoadBytes;
        const statementTimeoutS = Number(config.statementTimeoutS) || snowflakeConfig.settings.statementTimeoutS || settings.statementTimeoutS;
        const retries = config.retries === '' || config.retries === undefined || config.retries === null
          ? snowflakeConfig.settings.retries ?? settings.retries
          : Number(config.retries);
        const purge = settings.purge ?? snowflakeConfig.settings.purge;
        const waitForLoad = settings.waitForLoad ?? snowflakeConfig.settings.waitForLoad;
        const onError = config.onError || snowflakeConfig.settings.onError || settings.onError;
        if (file.size > maxLoadBytes) {
          throw codedError('SNOWFLAKE_LOAD_TOO_LARGE', `Compressed file exceeds maxLoadBytes (${maxLoadBytes})`);
        }
        const result = await injectedKit.retry(async ({ attempt, signal }) => {
          attemptNumber = attempt;
          const connection = await acquireWithTimeout(snowflakeConfig, snowflakeConfig.settings.acquireTimeoutMs, signal);
          let destroyConnection = false;
          const statementTracking = {
            onStatement: (statement) => snowflakeConfig.activeStatements.set(statement, connection),
            onSettled: (statement) => snowflakeConfig.activeStatements.delete(statement),
            onCancelError: () => { destroyConnection = true; }
          };
          try {
            const putSql = `PUT ${quoteSql(`file://${file.filePath}`)} ${stage} AUTO_COMPRESS = FALSE OVERWRITE = FALSE`;
            await executeWithLimit(connection, {
              sql: putSql,
              binds: [],
              maxRows: 10,
              timeoutMs: (statementTimeoutS + 10) * 1000,
              signal,
              ...statementTracking,
              parameters: { ...(snowflakeConfig.settings.sessionParameters || {}), MULTI_STATEMENT_COUNT: 1, STATEMENT_TIMEOUT_IN_SECONDS: statementTimeoutS }
            });

            if (mode === 'copy') {
              const copySql = `COPY INTO ${table} FROM ${stage} FILES = (${quoteSql(file.filename)}) ${fileFormat} ON_ERROR = ${quoteSql(onError)} PURGE = ${purge ? 'TRUE' : 'FALSE'}`;
              const copied = await executeWithLimit(connection, {
                sql: copySql,
                binds: [],
                maxRows: 10,
                timeoutMs: (statementTimeoutS + 10) * 1000,
                signal,
                ...statementTracking,
                parameters: { ...(snowflakeConfig.settings.sessionParameters || {}), MULTI_STATEMENT_COUNT: 1, STATEMENT_TIMEOUT_IN_SECONDS: statementTimeoutS }
              });
              const row = copied.rows[0] || {};
              return {
                rowsLoaded: Number(responseValue(row, 'rows_loaded') || 0),
                errorsSeen: Number(responseValue(row, 'errors_seen') || 0),
                firstError: responseValue(row, 'first_error') || null
              };
            }

            const submittedAt = Date.now();
            // Snowflake caps key-pair JWT lifetime at one hour; sign a fresh token for every REST call.
            const bearer = () => `BEARER ${createSnowflakeJwt(snowflakeConfig.settings, snowflakeConfig.signingKey, snowflakeConfig.fingerprint)}`;
            bearer(); // fail fast on missing signing material before any REST request
            const accountHost = `${snowflakeConfig.settings.account}.snowflakecomputing.com`;
            const url = `https://${accountHost}/v1/data/pipes/${encodeURIComponent(pipe)}/insertFiles?requestId=${snowpipeRequestId}`;
            const restSignal = () => AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, loadDeadline - Date.now()))]);
            let response;
            try {
              response = await fetch(url, {
                method: 'POST',
                headers: {
                  authorization: bearer(),
                  'content-type': 'application/json'
                },
                body: JSON.stringify({ files: [{ path: file.filename, size: file.size }] }),
                signal: restSignal()
              });
            } catch (error) {
              if (Date.now() >= loadDeadline) throw codedError('SNOWFLAKE_LOAD_TIMEOUT', 'Snowpipe request exceeded loadTimeoutS');
              throw error;
            }
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw Object.assign(new Error(body.message || `Snowpipe returned HTTP ${response.status}`), { statusCode: response.status, code: `SNOWFLAKE_HTTP_${response.status}` });
            const result = { requestId: snowpipeRequestId, response: body, file: file.filename };
            if (waitForLoad) {
              const startTime = new Date(submittedAt - 30000).toISOString();
              while (Date.now() < loadDeadline) {
                const historyUrl = `https://${accountHost}/v1/data/pipes/${encodeURIComponent(pipe)}/loadHistoryScan?startTimeInclusive=${encodeURIComponent(startTime)}&requestId=${randomUUID()}`;
                let historyResponse;
                try {
                  historyResponse = await fetch(historyUrl, {
                    headers: { authorization: bearer(), accept: 'application/json' },
                    signal: restSignal()
                  });
                } catch (error) {
                  if (Date.now() >= loadDeadline) throw codedError('SNOWFLAKE_LOAD_TIMEOUT', 'Snowpipe history exceeded loadTimeoutS');
                  throw error;
                }
                const history = await historyResponse.json().catch(() => ({}));
                if (!historyResponse.ok) throw Object.assign(new Error(history.message || `Snowpipe history returned HTTP ${historyResponse.status}`), { statusCode: historyResponse.status, code: `SNOWFLAKE_HTTP_${historyResponse.status}` });
                const loadedFile = history.files?.find((entry) => entry.path === file.filename);
                if (loadedFile && ['LOADED', 'LOAD_FAILED', 'PARTIALLY_LOADED'].includes(loadedFile.status)) {
                  if (loadedFile.status !== 'LOADED') {
                    throw codedError('SNOWFLAKE_LOAD_FAILED', `Snowpipe reported ${loadedFile.status} for ${file.filename}: ${loadedFile.firstError || 'file was not fully loaded'}`);
                  }
                  result.loadStatus = loadedFile.status;
                  result.rowsLoaded = Number(loadedFile.rowsInserted || 0);
                  result.errorsSeen = Number(loadedFile.errorsSeen || 0);
                  result.firstError = loadedFile.firstError || null;
                  break;
                }
                await injectedKit.sleep(Math.min(snowflakeConfig.settings.loadPollIntervalMs, loadDeadline - Date.now()), signal);
              }
              if (!result.loadStatus) throw codedError('SNOWFLAKE_LOAD_TIMEOUT', 'Snowpipe did not report a final file status before loadTimeoutS');
            }
            return result;
          } finally {
            await snowflakeConfig.release(connection, destroyConnection);
          }
        }, {
          attempts: retries + 1,
          backoff: injectedKit.backoff({ initial: 250, max: 5000, jitter: 'full' }),
          signal: k.signal,
          retryOn: (error) => {
            if (error.code === 'SNOWFLAKE_LOAD_FAILED' || (mode === 'snowpipe' && Date.now() >= loadDeadline)) return false;
            if (error.statusCode) return error.statusCode === 429 || error.statusCode >= 500;
            return classifyError(error) === 'transient';
          }
        });

        msg.redkern = msg.redkern || {};
        msg.redkern.snowflake = msg.redkern.snowflake || {};
        if (mode === 'copy') {
          msg.redkern.snowflake.load = result;
          metrics?.inc('redkern_snowflake_load_rows_total', { node: node.name || node.id, mode }, result.rowsLoaded);
        } else {
          msg.redkern.snowflake.load = result;
        }
        metrics?.inc('redkern_snowflake_load_bytes_total', { node: node.name || node.id, mode }, file.size);
        metrics?.observe('redkern_snowflake_load_seconds', { mode }, (Date.now() - started) / 1000);
        metrics?.inc('redkern_snowflake_queries_total', { node: node.name || node.id, outcome: 'ok' });
        send(msg);
      } finally {
        await removeLoadFile(file);
      }
    }

    k.onInput(async (msg, send) => {
      activeCount += 1;
      k.status('ok', `running ${activeCount}`);
      try {
        try {
          await injectedKit.withTimeout(snowflakeConfig.ready, snowflakeConfig.settings.startQueueTimeoutMs || 30000, {
            signal: k.signal,
            code: 'SNOWFLAKE_START_QUEUE_TIMEOUT'
          });
          await load(msg, send);
          k.status('ok', 'ok');
        } catch (cause) {
          const message = snowflakeConfig.redactText ? snowflakeConfig.redactText(cause.message || 'Snowflake load failed') : cause.message || 'Snowflake load failed';
          const error = Object.assign(new Error(message), { code: cause.code === undefined || cause.code === null || cause.code === '' ? 'SNOWFLAKE_LOAD_ERROR' : String(cause.code) });
          const outcome = error.code === 'SNOWFLAKE_LOAD_TIMEOUT' || error.code === 'SNOWFLAKE_STATEMENT_TIMEOUT'
            ? 'timeout'
            : error.code === 'SNOWFLAKE_CANCELLED' || k.signal.aborted
              ? 'cancelled'
              : 'error';
          metrics?.inc('redkern_snowflake_queries_total', { node: node.name || node.id, outcome });
          if (error.code.startsWith('SNOWFLAKE_')) {
            metrics?.inc('redkern_snowflake_errors_total', { node: node.name || node.id, code: error.code });
          }
          k.status('error', error.code);
          if (settings.errorMode === 'output') {
            const errorMsg = { ...msg, error: { message: error.message, code: error.code, source: { id: node.id, type: 'redkern-snowflake-load', name: node.name } } };
            send([null, errorMsg]);
          } else throw error;
        }
      } finally {
        activeCount -= 1;
        if (!activeCount) k.status('ok', 'ok');
      }
    }, { concurrency: snowflakeConfig?.settings?.max || 4, maxQueue: 100 });
  }

  RED.nodes.registerType('redkern-snowflake-load', SnowflakeLoad);
};