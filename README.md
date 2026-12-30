# @redkern/node-red-snowflake

Node-RED palette for Snowflake connection pooling, parameterized queries, and staged file loads. The 1.0.1 release adds importable query/load examples and updates the shared kit to 1.5.1. Live key-pair query, PUT/COPY, Snowpipe, second-key login, long-idle checks, and hosted Snowflake integration pass. Workload Identity is experimental and has not been validated live. Shared Node-RED/npm CLI dependency alerts remain open outside the supported Docker runtime; three time-limited, evidence-backed OS findings are documented in the image scan exceptions. See [docs/release-checklist.md](docs/release-checklist.md) and [docs/spec.md](docs/spec.md) for scope and remaining release steps.

**Publishing:** See [docs/publishing.md](docs/publishing.md) for the one-time npm bootstrap and Trusted Publisher setup. Stable releases use GitHub Actions with npm trusted publishing (OIDC).

## Requirements

- Node.js 22 or newer
- Node-RED 4.1.x or 5.x
- Snowflake Node.js SDK 3.4.1, pinned exactly
- `@redkern/node-red-kit` 1.5.1

Install the package into the Node-RED user directory:

```sh
npm install @redkern/node-red-snowflake
```

## Example flows

Import `examples/query.json` for a parameterized query or `examples/load.json` to load sample rows with `PUT` and `COPY INTO`. Set `SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_USER`, and `SNOWFLAKE_PRIVATE_KEY` in the Node-RED runtime environment before deploying. The load example also requires the internal stage `MY_DB.MY_SCHEMA.INGEST_STAGE` and target table `MY_DB.MY_SCHEMA.INGEST_TARGET`; change those identifiers to match your Snowflake objects.

The Snowflake SDK brings a substantial dependency tree. An earlier alpha tarball was about 42.4 KB; a clean Node-RED 5 plus palette install with Kit 1.1.0 measured about 316 MB locally (including 314 MB node_modules), with Snowflake SDK at 5.9 MB and kit at 232 KB. Measure the final deployment image separately because it includes the host runtime and platform-specific optional dependencies.

## Configuration

Add a `redkern-snowflake-config` config node and select either key-pair authentication or experimental Workload Identity. Workload Identity has not been validated against a live Snowflake account and is outside the current production scope. Password authentication is not supported.

For key-pair auth, choose one key source:

- `credentials`: private key and passphrase are Node-RED credentials, never normal flow properties.
- `file`: mount a PEM secret and provide its path.
- `env`: provide the environment variable name containing the PEM.

Keys are parsed at startup, must be RSA 2048-bit or stronger, and are converted to PKCS#8 before being passed to the driver. The editor does not expose the key value. Keypair rotation still requires a deploy; update `RSA_PUBLIC_KEY_2` first and rotate outside peak traffic.

For experimental EKS IRSA testing, choose Workload Identity, keep the provider at `AWS`, and configure the Snowflake service user with `WORKLOAD_IDENTITY = (TYPE = AWS ARN = '<role arn>')`. No private key is read in this mode. Azure and GCP providers are also experimental; "AWS outbound JWT" switches to STS `GetWebIdentityToken` and needs an `ISSUER` on the Snowflake user. Live authentication has not yet been verified for any of these providers; see [docs/wif-irsa-runbook.md](docs/wif-irsa-runbook.md).

Config-node pool defaults are `max: 4`, `min: 0`, 30-second acquire timeout, 60-second idle timeout, and a 30-second eviction interval. Approximate session ceiling is `max × replica count`. Put heavy or critical flows on a separate config node to isolate pool contention.

Idle timeout may be configured up to 24 hours for long-lived pool acceptance runs; the default remains 60 seconds.

The config node also accepts session context, `sessionParameters` JSON, query tag base, startup/close budgets, row and batch defaults, retry count, and load defaults. Node-level values override config defaults when non-empty.

`sessionParameters` is a JSON object of Snowflake session parameters, for example `{"TIMEZONE": "UTC", "WEEK_START": 1}`. The Snowflake Node.js SDK has no connection-level option for arbitrary session parameters, so the palette sends them with every query, PUT, COPY, and connection test statement. Names must be Snowflake parameter identifiers and values must be strings, numbers, or booleans. `MULTI_STATEMENT_COUNT`, `STATEMENT_TIMEOUT_IN_SECONDS`, and `QUERY_TAG` are owned by the palette and are rejected here; use the statement timeout and query tag settings instead.

`loginTimeoutS` bounds the editor's Test connection login. Pool logins are bounded by the pool acquire timeout; the SDK login retry budget is `max(300, loginTimeoutS)` seconds because `snowflake-sdk` enforces a 300-second floor.
Test connection uses only the current editor form values, including unsaved edits. For key-pair authentication, enter the private key in the form to test it; the deployed key is never used as a fallback. Node-RED may show `__PWRD__` for a stored credential; this is a mask, not a key, so the test reports that the key must be entered.

## Query node

The query node runs SQL stored in the node. `msg.sqlText` is ignored unless `allowMsgSql` is explicitly enabled. Values are passed only through `msg.binds` or the typed binds input. Multiple statements are rejected, and every execute includes `MULTI_STATEMENT_COUNT: 1`.

New nodes default to `maxRows: 10000`; the stream reads one extra row to detect truncation. Add SQL `LIMIT` as well: the row cap protects process memory, not warehouse credits. `failOnTruncate` turns truncation into `SNOWFLAKE_RESULT_TOO_LARGE`. Chunk mode emits one message per batch and marks `msg.redkern.snowflake.chunk.last` on the final message.

`errorMode` values:

- `output`: result on output 1, catch-style error message on output 2.
- `catch`: throw through Node-RED's normal Catch node path.
- `legacy`: preserve `msg.payload`, write `msg.results`, `msg.snoflakeTimings`, `msg.snoflakeMeta`, and `msg.error`, and also call `node.error` on failures.

Set `legacyMsgFields: true` for flows migrating from the existing function node. This legacy profile deliberately does not cap rows and leaves driver result types unchanged. It can still time out and retry read-only requests. An unbounded legacy SELECT can exhaust process memory.

New messages include `msg.redkern.snowflake` with query ID, row count, truncation, pool wait, execution duration, total duration, and attempt number. Large NUMBER values remain strings by default; dates are ISO strings.

## Load node

The load node accepts an array of objects, a string, or a Buffer as data. Arrays are streamed to a temporary gzip file in `tmpDir` (default `os.tmpdir()`). CSV and NDJSON are supported. Set `maxLoadBytes` to cap the compressed artifact.

The default CSV format skips one header row and recognizes double-quoted fields, including embedded commas, escaped quotes, and newlines. When overriding `fileFormat`, supply matching options (including `FIELD_OPTIONALLY_ENCLOSED_BY` for quoted CSV).

Strings are always loaded as data, even when they look like an existing path. To load a local file, set the node's "Input is" option (`inputKind: file`) and list allowed absolute directories in the config node's `loadFileRoots` (one per line). Paths are resolved through symlinks and rejected with `SNOWFLAKE_LOAD_FILE_NOT_ALLOWED` when they leave those directories. File input is disabled while that list is empty. Keep the list narrow and never include the Node-RED user directory, because it contains `flows_cred.json`.

`copy` mode runs `PUT` and `COPY INTO` for an explicit internal stage and table. Snowflake `PUT` does not upload to external stages. `snowpipe` mode runs `PUT` and calls the Snowpipe REST `insertFiles` endpoint; it requires key-pair auth and an internal stage. The JWT subject uses the account identifier without region, cloud, or privatelink suffixes, and a fresh token is signed for each REST call so long `waitForLoad` polling never outlives Snowflake's one-hour token limit. Optional wait mode polls `loadHistoryScan`. Stage, table, pipe, and file-format names are validated; this node does not create Snowflake objects.

With `waitForLoad`, `LOAD_FAILED` and `PARTIALLY_LOADED` go to the configured error path as `SNOWFLAKE_LOAD_FAILED`, not the success output. Terminal load failures and HTTP 4xx responses other than 429 are not retried.

Create a dedicated Snowflake service user (`TYPE = SERVICE`) and grant the role only the objects the flow uses. For example:

```sql
CREATE ROLE NODE_RED_SNOWFLAKE;
GRANT USAGE ON WAREHOUSE APP_WH TO ROLE NODE_RED_SNOWFLAKE;
GRANT USAGE ON DATABASE APP_DB TO ROLE NODE_RED_SNOWFLAKE;
GRANT USAGE ON SCHEMA APP_DB.APP_SCHEMA TO ROLE NODE_RED_SNOWFLAKE;
GRANT SELECT, INSERT ON TABLE APP_DB.APP_SCHEMA.INGEST_TARGET TO ROLE NODE_RED_SNOWFLAKE;
GRANT READ, WRITE ON STAGE APP_DB.APP_SCHEMA.INGEST_STAGE TO ROLE NODE_RED_SNOWFLAKE;
GRANT ROLE NODE_RED_SNOWFLAKE TO USER NODE_RED_SERVICE;
```

For Snowpipe REST, the caller's default role needs `USAGE` on the pipe's database and schema plus `OPERATE` on the pipe to submit files. Grant `MONITOR` on the pipe only when `waitForLoad` is enabled and the node polls `loadHistoryScan`. The role that owns the pipe needs `READ` on its source stage and `INSERT` on the target table; if the same service role runs `PUT`, it also needs `WRITE` on the internal stage. Snowpipe REST polling does not require a warehouse. See [Snowflake's Snowpipe REST access control](https://docs.snowflake.com/en/user-guide/data-load-snowpipe-rest#label-snowpipe-rest-endpoints).

Stage binding in query mode requires `CREATE STAGE` on the schema and is disabled by default. Do not grant `CREATE STAGE` when stage binding is not enabled.

## Migration

1. Rotate any key that has ever been committed in a flow before migration.
2. Create a config node with the same account, user, warehouse, and database; preserve the old pool sizing if needed (`min: 2`, `max: 4`).
3. Replace the function node between the existing link-in/link-out with one query node configured with `allowMsgSql`, `legacyMsgFields`, and `errorMode: legacy`.
4. Set `statementTimeoutS` no higher than the callers' Link Call timeout. Link Call timeout does not cancel the Snowflake query by itself.
5. Remove the init flow and global pool in the same deploy. Restart the Node-RED process afterward to clear the old global-context pool.
6. After validation, move SQL into the node, disable dynamic SQL, select a modern error mode, and set a finite row limit in separate changes.

## Operations

Palette metrics use Prometheus text 0.0.4 and include pool wait/execution histograms, query/error/row counters, pool gauges labelled by config node (`config`, `state`), and load counters. A metrics source is announced through `redkern:metrics:register`. The local fallback listens on port 9553 (override with `REDKERN_SNOWFLAKE_INTERNAL_PORT`), binds loopback only, and requires `REDKERN_SNOWFLAKE_METRICS_TOKEN` or the equivalent private Node-RED setting. The palette-wide switch is `REDKERN_SNOWFLAKE_ENABLED`.

The driver is configured once with WARN logging, a Node-RED logger, and OCSP checks enabled. No `snowflake.log` file is written.

For the isolated Docker/key-pair deployment, mounted secrets, authenticated editor and metrics, and current deployment audit blockers, see [docs/docker-deployment.md](docs/docker-deployment.md). A healthy container is not a production approval.

## Development

```sh
npm test
npm run check-pack
npm run check-req-ids
npm run check-editor
npm run test:integration
npm run test:spike   # live Snowflake acceptance, see docs/live-spike.md
npm run test:readonly # live key-pair connection and SELECT only, see docs/live-spike.md
```

The live integration test is skipped unless its Snowflake environment variables are present. Never put test credentials in flow files or source control.

**Integration testing setup:** See [docs/integration-setup.md](docs/integration-setup.md) for configuring Snowflake test objects and GitHub Actions secrets.

The GitHub publish workflow requires both repository variables `ENABLE_NPM_PUBLISH=true` and `SNOWFLAKE_RELEASE_GATES_PASSED=true`, plus an npm trusted-publishing configuration. The release tag must match `package.json`. Keep those variables unset until the checklist is approved. See [docs/publishing.md](docs/publishing.md) and [docs/pre-publishing-checklist.md](docs/pre-publishing-checklist.md).
## License

Apache-2.0. See [LICENSE](LICENSE). Report security issues as described in [SECURITY.md](SECURITY.md).
