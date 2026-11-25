'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Metrics } = require('../lib/metrics');

test('renders Prometheus counters, gauges and histograms with escaped labels', () => {
  const metrics = new Metrics();
  metrics.inc('redkern_snowflake_queries_total', { node: 'query"1', outcome: 'ok' });
  metrics.set('redkern_snowflake_pool_connections', { state: 'in_use' }, 2);
  metrics.observe('redkern_snowflake_exec_seconds', { node: 'query-1' }, 0.05);
  const output = metrics.exposition();
  assert.match(output, /redkern_snowflake_queries_total\{node="query\\"1",outcome="ok"\} 1/);
  assert.match(output, /redkern_snowflake_pool_connections\{state="in_use"\} 2/);
  assert.match(output, /redkern_snowflake_exec_seconds_count\{node="query-1"\} 1/);
});