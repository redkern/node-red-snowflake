'use strict';

function codedError(code, message, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.code = code;
  return error;
}

function makeQueryTag(base, flowName, nodeName) {
  const clean = (value) => String(value || '').replace(/[;=]/g, '_');
  const suffix = `;flow=${clean(flowName)};node=${clean(nodeName)}`;
  return `${String(base || '').slice(0, Math.max(0, 2000 - suffix.length))}${suffix}`.slice(0, 2000);
}

function createChunkCollector(chunkSize, emit) {
  let current = [];
  let pending = null;
  let chunkIndex = 0;
  let rowCount = 0;
  let finished = false;

  function send(rows, last) {
    emit(rows, { index: chunkIndex, last });
    chunkIndex += 1;
  }

  return {
    push(row) {
      if (finished) throw new Error('Chunk collector is already finished');
      if (pending) {
        send(pending, false);
        pending = null;
      }
      current.push(row);
      rowCount += 1;
      if (current.length === chunkSize) {
        pending = current;
        current = [];
      }
    },
    finish() {
      if (finished) return rowCount;
      finished = true;
      if (pending && current.length) send(pending, false);
      if (current.length) send(current, true);
      else if (pending) send(pending, true);
      else if (chunkIndex === 0) send([], true);
      pending = null;
      current = [];
      return rowCount;
    },
    get rowCount() { return rowCount; },
    get chunkCount() { return chunkIndex; },
    get bufferedRows() { return current.length + (pending?.length || 0); }
  };
}

function executeStatement(connection, options) {
  return new Promise((resolve, reject) => {
    const statementOptions = {
      sqlText: options.sql,
      binds: options.binds,
      streamResult: true,
      fetchAsString: options.fetchAsString,
      parameters: options.parameters,
      complete(error, statement) {
        if (statement) options.onStatement?.(statement);
        if (error) {
          if (statement?.getQueryId?.()) error.queryId = statement.getQueryId();
          options.onSettled?.(statement);
          reject(error);
        } else resolve(statement);
      }
    };
    try {
      options.onStatement?.(connection.execute(statementOptions));
    } catch (error) {
      reject(error);
    }
  });
}

function cancelStatement(statement) {
  return new Promise((resolve, reject) => {
    if (!statement?.cancel) return resolve();
    statement.cancel((error) => error ? reject(error) : resolve());
  });
}

function readRows(statement, maxRows, onTruncate, options = {}) {
  return new Promise((resolve, reject) => {
    if (!statement?.streamRows) return resolve({ rows: [], rowCount: 0, truncated: false });
    const rows = [];
    const collectRows = options.collectRows !== false;
    let rowCount = 0;
    const stream = statement.streamRows();
    let truncated = false;
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve({ rows, rowCount, truncated });
    };
    stream.on('data', (row) => {
      if (rowCount < maxRows) {
        const currentIndex = rowCount;
        rowCount += 1;
        if (collectRows) rows.push(row);
        try {
          options.onRow?.(row, currentIndex);
        } catch (error) {
          finish(error);
          stream.destroy?.(error);
        }
        return;
      }
      truncated = true;
      stream.pause?.();
      Promise.resolve(onTruncate?.()).then(() => {
        stream.destroy?.();
        finish();
      }, finish);
    });
    stream.once('error', finish);
    stream.once('end', () => finish());
  });
}

function normalizeRows(rows, statement, bigNumbersAs = 'string') {
  const columns = statement?.getColumns?.() || [];
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const normalized = row;
    for (const column of columns) {
      const name = column.getName?.();
      if (!name || !Object.hasOwn(normalized, name)) continue;
      const value = normalized[name];
      if (column.isNumber?.()) {
        if (value === null || value === undefined) continue;
        if (value === 'NULL') {
          normalized[name] = null;
          continue;
        }
        const text = String(value);
        if (bigNumbersAs === 'number') normalized[name] = Number(text);
        else if (column.getScale?.() > 0 && column.getPrecision?.() <= 15) normalized[name] = Number(text);
        else if (column.getScale?.() === 0) {
          const integer = BigInt(text);
          normalized[name] = integer <= BigInt(Number.MAX_SAFE_INTEGER) && integer >= BigInt(Number.MIN_SAFE_INTEGER)
            ? Number(text)
            : text;
        } else normalized[name] = text;
      } else if ((column.isDate?.() || column.isTimestamp?.() || column.isTimestampLtz?.() || column.isTimestampNtz?.() || column.isTimestampTz?.()) && value instanceof Date) {
        normalized[name] = value.toISOString();
      }
    }
    return normalized;
  });
}

async function executeWithLimit(connection, options) {
  const timeoutMs = options.timeoutMs;
  let statement;
  let cancelFailed = false;
  let timedOut = false;
  let abortHandler;
  const cancel = async () => {
    try {
      await cancelStatement(statement);
    } catch (error) {
      cancelFailed = true;
      options.onCancelError?.(error, statement?.getQueryId?.());
    }
  };

  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      void cancel().then(() => reject(codedError('SNOWFLAKE_STATEMENT_TIMEOUT', `Statement exceeded ${Math.ceil(timeoutMs / 1000)} seconds`)));
    }, timeoutMs);
    timer.unref?.();
  });
  const aborted = new Promise((_, reject) => {
    if (!options.signal) return;
    abortHandler = () => {
      void cancel().then(() => reject(codedError('SNOWFLAKE_CANCELLED', 'Snowflake query was cancelled')));
    };
    if (options.signal.aborted) abortHandler();
    else options.signal.addEventListener('abort', abortHandler, { once: true });
  });

  const operation = (async () => {
    statement = await executeStatement(connection, {
      sql: options.sql,
      binds: options.binds,
      parameters: options.parameters,
      fetchAsString: options.fetchAsString,
      onStatement: (value) => {
        statement = value;
        options.onStatement?.(value);
      }
    });
    const queryId = statement?.getQueryId?.();
    const result = await readRows(statement, options.maxRows, cancel, {
      collectRows: options.collectRows,
      onRow: options.onRow
        ? (row, index) => options.onRow(row, index, statement)
        : undefined
    });
    return { ...result, queryId, statement };
  })();

  try {
    const result = await Promise.race([operation, timeout, aborted]);
    if (options.failOnTruncate && result.truncated) {
      throw Object.assign(
        codedError('SNOWFLAKE_RESULT_TOO_LARGE', `Result exceeded maxRows (${options.maxRows})`),
        { queryId: result.queryId }
      );
    }
    return { ...result, cancelFailed, timedOut };
  } catch (error) {
    if (timedOut) error.code = 'SNOWFLAKE_STATEMENT_TIMEOUT';
    throw Object.assign(error, { queryId: statement?.getQueryId?.(), cancelFailed, timedOut });
  } finally {
    clearTimeout(timer);
    if (abortHandler) options.signal.removeEventListener('abort', abortHandler);
    options.onSettled?.(statement);
  }
}

module.exports = { codedError, createChunkCollector, executeWithLimit, makeQueryTag, normalizeRows, readRows };