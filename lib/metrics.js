'use strict';

const definitions = {
  redkern_snowflake_pool_wait_seconds: ['Snowflake pool acquisition wait time', 'histogram'],
  redkern_snowflake_exec_seconds: ['Snowflake statement execution time', 'histogram'],
  redkern_snowflake_queries_total: ['Snowflake queries by node and outcome', 'counter'],
  redkern_snowflake_errors_total: ['Snowflake errors by node and palette error code', 'counter'],
  redkern_snowflake_rows_total: ['Rows returned by Snowflake queries', 'counter'],
  redkern_snowflake_pool_connections: ['Snowflake pool connections by state', 'gauge'],
  redkern_snowflake_load_bytes_total: ['Bytes loaded through Snowflake', 'counter'],
  redkern_snowflake_load_rows_total: ['Rows loaded through Snowflake', 'counter'],
  redkern_snowflake_load_seconds: ['Snowflake load operation duration', 'histogram']
};
const buckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300];

class Metrics {
  constructor() {
    this.values = new Map();
    this.histograms = new Map();
  }

  key(name, labels) {
    return `${name}|${JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)))}`;
  }

  inc(name, labels = {}, amount = 1) {
    const key = this.key(name, labels);
    this.values.set(key, { name, labels, value: (this.values.get(key)?.value || 0) + amount });
  }

  set(name, labels = {}, value) {
    this.values.set(this.key(name, labels), { name, labels, value });
  }

  observe(name, labels = {}, value) {
    const key = this.key(name, labels);
    const current = this.histograms.get(key) || { name, labels, count: 0, sum: 0, buckets: new Map() };
    current.count += 1;
    current.sum += value;
    for (const bucket of buckets) {
      if (value <= bucket) current.buckets.set(bucket, (current.buckets.get(bucket) || 0) + 1);
    }
    this.histograms.set(key, current);
  }

  exposition() {
    const lines = [];
    for (const [name, [help, type]] of Object.entries(definitions)) {
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
      for (const item of this.values.values()) {
        if (item.name === name) lines.push(`${name}${formatLabels(item.labels)} ${item.value}`);
      }
      for (const item of this.histograms.values()) {
        if (item.name !== name) continue;
        for (const bucket of buckets) {
          lines.push(`${name}_bucket${formatLabels({ ...item.labels, le: bucket })} ${item.buckets.get(bucket) || 0}`);
        }
        lines.push(`${name}_bucket${formatLabels({ ...item.labels, le: '+Inf' })} ${item.count}`);
        lines.push(`${name}_sum${formatLabels(item.labels)} ${item.sum}`);
        lines.push(`${name}_count${formatLabels(item.labels)} ${item.count}`);
      }
    }
    return `${lines.join('\n')}\n`;
  }
}

function formatLabels(labels) {
  const entries = Object.entries(labels);
  if (!entries.length) return '';
  const escaped = entries.map(([key, value]) => `${key}="${String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"')}"`);
  return `{${escaped.join(',')}}`;
}

module.exports = { Metrics };