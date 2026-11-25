# Specification Traceability

The pinned driver is `snowflake-sdk` 3.4.1. Its installed declarations expose generic-pool options, `createPool`, connection `isValidAsync`, `streamRows`, `cancel`, per-statement `parameters`/`fetchAsString`, `arrayBindingThreshold`, and `WORKLOAD_IDENTITY`. Snowpipe REST endpoints and bearer JWT semantics were checked against the Snowflake REST documentation. These checks do not replace a live Snowflake account or EKS IRSA spike.

## Requirement status

| ID | Status | Evidence or remaining gate |
|---|---|---|
| SNF-ARCH-1 | Partial | Three node types are registered; palette currently ships in alpha. |
| SNF-ARCH-2 | Partial | Config-owned pool, startup probe, acquire queue timeout, and close cleanup are implemented; verify redeploy under live traffic. |
| SNF-ARCH-3 | Partial | `snowflake-sdk` 3.4.1 and kit 1.1.0 are pinned; live compatibility spike remains. |
| SNF-ARCH-4 | Implemented | Query/load concurrency follows pool max and startup readiness is timeout-bounded; separate-pool guidance is in README. |
| SNF-ARCH-5 | Implemented | `POST /redkern/snowflake/test` is registered with `redkern.snowflake.write` permission and JSON-only kit handling. |
| SNF-ARCH-6 | Partial | Global WARN logger, no file logger, OCSP enabled; driver-level customization is not exposed. |
| SNF-AUTH-1 | Partial | Keypair and WIF options are available; WIF passes the SDK-required `workloadIdentityProvider` (AWS default, AZURE/GCP, optional AWS outbound JWT). Live WIF/IRSA remains unverified; see docs/wif-irsa-runbook.md. |
| SNF-AUTH-2 | Partial | Account, user, role, warehouse, database, schema, tag and session context are available; `sessionParameters` are validated and applied per statement because the SDK has no connection-level option (live spike must confirm per-statement acceptance). |
| SNF-AUTH-3 | Implemented | RSA minimum size, PKCS#1 acceptance, PKCS#8 conversion, correct/wrong passphrase, credentials/file/env sources, and fingerprint are unit-tested. |
| SNF-AUTH-4 | Partial | Fingerprint is computed; editor display and live key rotation acceptance remain. |
| SNF-AUTH-5 | Implemented | README documents `TYPE=SERVICE`, a dedicated least-privilege role, and example object grants; the palette does not alter Snowflake grants. |
| SNF-AUTH-6 | Partial | Auth-class factory failure is constructor-tested: a waiting acquire receives the original auth code and does not loop logins; Snowflake account outage/recovery remains live acceptance. |
| SNF-AUTH-7 | Implemented | Test route opens a separate connection bounded by `loginTimeoutS`, runs current user/role/warehouse query, redacts driver errors, and always destroys the connection. |
| SNF-CFG-1 | Partial | Shared pool/query/load defaults are runtime-configurable, inherited placeholders/tri-state overrides and close-budget warning are implemented; process-global driver log-level customization remains unavailable per config node. |
| SNF-Q-1 | Implemented | Node SQL is default; `msg.sqlText` requires explicit opt-in. |
| SNF-Q-2 | Implemented | Typed binds and `msg.binds`; no SQL text interpolation. |
| SNF-Q-3 | Partial | INSERT-only array binds, row/value limits, and driver threshold on/off wiring are unit-tested; actual stage-binding PUT privileges/behavior require the live spike. |
| SNF-Q-4 | Implemented | Per-query tag includes sanitized flow/node suffix and is capped at 2000 characters. |
| SNF-Q-5 | Implemented | Multi-statement count is fixed at 1 and additional statements are rejected. |
| SNF-Q-6 | Implemented | Output, Catch, and legacy error routing are present and constructor-tested. |
| SNF-Q-7 | Implemented | New payload contract and legacy payload preservation are present. |
| SNF-Q-8 | Implemented | Query IDs are attached to metadata and error logs when the driver provides one, including truncation errors. |
| SNF-Q-9 | Partial | Legacy success, SQL failure, empty SQL, payload preservation, timing fields, and driver types are constructor-tested; before/after comparison against the production function flow remains. |
| SNF-LOAD-1 | Partial | Array/string/Buffer/file inputs and gzip temp files are implemented and a 10k-row NDJSON stream is tested; deployment-scale throughput remains. |
| SNF-LOAD-2 | Partial | Unique file names and non-overwriting PUT are implemented; validate each supported Snowflake stage type. |
| SNF-LOAD-3 | Partial | COPY options, result mapping, and purge are implemented; live idempotency test remains. |
| SNF-LOAD-4 | Partial | JWT account identifier strips region/cloud/privatelink suffixes and tokens are re-signed per REST call; mock REST test verifies bearer JWT, requestId reuse after 429, insertFiles response, and loadHistoryScan status; live Snowpipe auth/permissions remain. |
| SNF-LOAD-5 | Implemented | Compressed byte limit is checked before pool acquire, temporary files are cleaned on rejection, and a 10k-row NDJSON array is covered through the gzip stream. |
| SNF-LOAD-6 | Partial | Mocked PUT retry reuses the same generated file and Snowpipe retry reuses requestId; live cancellation/chaos and Snowflake COPY idempotency remain. |
| SNF-LOAD-7 | Partial | Least-privilege grants are documented; verify actual grants against the test account role. |
| SNF-LOAD-8 | Implemented | Load byte/row counters and duration histogram are emitted and covered through the mocked load-node runtime. |
| SNF-POOL-1 | Partial | SDK `retryTimeout` is passed in seconds (`max(300, loginTimeoutS)`); concurrent acquires share one factory error listener. Pool options/eviction, startup probe, late acquire, and in-use gauge transitions are unit-tested; long-idle connection acceptance remains live. |
| SNF-POOL-2 | Implemented | Default min is zero; README documents max × replica ceiling. |
| SNF-REL-1 | Partial | Late acquire is released after timeout and cached auth failures surface instead of pool timeout; outage behavior remains live acceptance. |
| SNF-REL-2 | Partial | Server timeout plus client cancel grace are set per statement; live cancellation verification remains. |
| SNF-REL-3 | Partial | Runtime tests prove transient SELECT retries and submitted INSERT does not; full network fault matrix remains. |
| SNF-REL-4 | Implemented | Chunk mode streams with a bounded two-chunk buffer and suppresses retries after the first emitted chunk; transient post-chunk error path is constructor-tested. |
| SNF-LIFE-1 | Partial | Constructor tests verify cancel-before-drain, destroy on cancel failure, and force-clear on drain timeout; live redeploy/connection leak acceptance remains. |
| SNF-LIFE-2 | Implemented | Constructor-level close test confirms active statement cancellation, `SNOWFLAKE_CANCELLED`, and connection release. |
| SNF-LIFE-3 | Partial | Config startup uses kit retries and status; live outage/recovery remains. |
| SNF-RES-1 | Partial | Stream stops at maxRows + 1 and object-result heap benchmark passes; million-row live warehouse/truncation acceptance remains. |
| SNF-RES-2 | Implemented | Chunk messages stream before query completion with bounded buffering, index/final marker, and maxRows enforcement; downstream backpressure remains unavailable in Node-RED. |
| SNF-RES-3 | Partial | NUMBER and DATE conversion is implemented; confirm all Snowflake variants in account integration. |
| SNF-SEC-1 | Implemented | Dynamic SQL is opt-in and logged as a warning. Load file input is opt-in per node and confined to config `loadFileRoots` after symlink resolution; string payloads are always data. |
| SNF-SEC-2 | Partial | Credentials/file/env secrets are registered with kit redaction, and resolved-key echo is unit-tested; inspect flows_cred deployment policy. |
| SNF-SEC-3 | Partial | SQL preview is capped at 100 characters, binds are excluded, and known secrets echoed in driver errors are redacted in output messages; review raw driver errors in live account tests. |
| SNF-SEC-4 | Implemented | README includes the service-user requirement and an example least-privilege SQL role. |
| SNF-SEC-5 | Partial | OCSP remains enabled; disabling is not exposed. |
| SNF-MET-1 | Partial | Pool gauges are labelled by config node. Metric exposition, load counters/errors, and in-use pool gauge borrow/release transitions are unit/runtime-tested; idle/waiting gauges and aggregation with the production metrics palette need live validation. |
| SNF-MET-2 | Partial | Kit source registration and loopback fallback route exist; validate with the production Prometheus palette. |
| SNF-MET-3 | Partial | Status labels and timing message fields exist; throughput status is approximate. |
| SNF-UI-1 | Implemented | Palette uses `#CFEAF9` with a table-header motif. |
| SNF-UI-2 | Implemented | Localized palette labels, query/load action icons, and user@account config label follow the mockup. |
| SNF-UI-3 | Implemented | General/Reliability/Advanced tabs, inherited defaults, legacy unbounded-memory guidance, and chunks/legacy incompatibility are implemented. |
| SNF-UI-4 | Implemented | Query output and optional error output are defined. |
| SNF-UI-5 | Implemented | General/Options/Reliability tabs, config-default hints, and inheritable boolean overrides are implemented; browser smoke on Node-RED 4.1.16 and 5.0.8 verified palette nodes, Query/Load tabs and visible fields, config-node General/Session/Pool/Defaults, and Test connection control without deploying temporary flows. |
| SNF-MIG-1 | Implemented | No legacy palette is registered. |
| SNF-MIG-2 | Implemented | Function-node replacement steps and legacy fields are documented. |
| SNF-MIG-3 | Implemented | Link Call timeout responsibility is documented. |
| SNF-MIG-4 | Implemented | Empty-SQL and SQL-error legacy behavior are constructor-tested: payload/result/error fields and exact node.error contract are preserved. |
| SNF-OPS-1 | Partial | Engine/peer ranges are defined; Node 22/24 full release gates and clean packed-tarball runtime/editor smokes across Node-RED 4.1.16/5.0.8 pass locally; hosted GitHub Actions matrix evidence remains. |
| SNF-OPS-2 | Implemented | Package checks, requirement traceability, editor validation, and en-US Node-RED message/help catalogs are included in release gates. |
| SNF-OPS-3 | Partial | Mocked unit tests plus the live spike suite (`test/integration/spike.test.js`, docs/live-spike.md) exist; CI job runs it with secrets and uploads `spike-report.json`; secrets not yet configured. |
| SNF-OPS-4 | Pending | Live Snowflake/EKS spike has not been run. |
| SNF-NFR-1 | Implemented | `npm run test:performance` measures actual `k.onInput` dispatch, acquire/retry/query stream/type conversion, query tag/parameters, and `msg.payload`/metadata construction with a mock driver; latest full-gate p99 Node 22.23.3 0.689 ms, Node 24.21.0 0.746 ms against the 5 ms limit. Blocking CI and `prepublishOnly` run it on both majors. |
| SNF-NFR-2 | Implemented | Pinned `snowflake-sdk` 3.4.1 `Result` → `Chunk.getRows()` JSON parsing → `RowStream.externalizeRow()` benchmark. Limits: 2.5× hard cap; regression cap is 10% over per-profile Node 22 baseline (Latin 2.215×, Cyrillic 2.242×); heap after releasing `msg.payload` must return within 5% of pre-query baseline. Latest Node 22.23.3/24.21.0 runs measured Latin 2.206×/2.205× and Cyrillic 2.242×/2.242×; residual heap was 2.16%/1.76%, respectively (alpha.1, SDK 3.4.0). Re-run on SDK 3.4.1, Node 22.23.4: Latin 2.206×, Cyrillic 2.242×, residual 2.15%/0.36%. Blocking CI and `prepublishOnly` run both profiles. |

## Live spike gates

Before beta, run the pinned SDK against a test Snowflake account for per-statement `QUERY_TAG`, `STATEMENT_TIMEOUT_IN_SECONDS`, `MULTI_STATEMENT_COUNT`, array binding threshold, `PUT`, Snowpipe REST JWT, and WIF on EKS/IRSA. Record results here and hide or adapt any unsupported behavior. Snowpipe Streaming remains outside this package scope.