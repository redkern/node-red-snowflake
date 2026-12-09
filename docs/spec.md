# Specification Traceability

The pinned driver is `snowflake-sdk` 3.4.1. Its installed declarations expose generic-pool options, `createPool`, connection `isValidAsync`, `streamRows`, `cancel`, per-statement `parameters`/`fetchAsString`, `arrayBindingThreshold`, and `WORKLOAD_IDENTITY`. Snowpipe REST endpoints and bearer JWT semantics were checked against the Snowflake REST documentation. These checks do not replace a live Snowflake account or EKS IRSA spike.

## Requirement status

The current deployment acceptance target is Docker, key-pair authentication,
and new flows. Workload Identity is experimental, unverified live, and outside
the 1.0 supported scope. Existing flows are migrated manually and validated in
staging; automatic migration and production output parity are not claimed.
The local Distroless image scan has no unwaived HIGH/CRITICAL findings and no
Node.js package findings. The build-time npm CLI dependency is removed from the
runtime image. Hosted CI,
including the Snowflake integration suite on a disposable self-hosted ARM64
runner, passed for commit `5d60c6d` (run 48150896217). The workflow uses that
runner only on pushes to `main`; the enablement variable is false until another
runner is online. Local credentialed acceptance of the Distroless runtime
passed on 2026-12-08. See [docker-deployment.md](docker-deployment.md) for
details.

| ID | Status | Evidence or remaining gate |
|---|---|---|
| SNF-ARCH-1 | Partial | Three node types are registered; the stable 1.0.0 release candidate is prepared but not yet published. |
| SNF-ARCH-2 | Implemented | Config-owned pool, startup probe and acquire queue timeout are implemented; live config close cancels a running query and drains/disconnects the pool, and forced close destroys an unreleased connection (2026-12-08). |
| SNF-ARCH-3 | Partial | `snowflake-sdk` 3.4.1 and kit 1.5.0 are pinned; live key-pair/query/PUT/COPY/Snowpipe and already-registered second-key login pass (2026-12-08). Docker smoke, credentialed acceptance of the Distroless runtime and the real 90-minute same-session idle test pass. The local image has no Node.js package findings or unwaived HIGH/CRITICAL findings; npm CLI is omitted because module installation is unsupported. Hosted CI passed on `3ccb9ca` (run 48291008230), with Snowflake integration skipped; the current alpha.2 code's live integration passed locally on Node 24.23.0 (2026-12-09). |
| SNF-ARCH-4 | Implemented | Query/load concurrency follows pool max and startup readiness is timeout-bounded; separate-pool guidance is in README. |
| SNF-ARCH-5 | Implemented | `POST /redkern/snowflake/test` is registered with `redkern.snowflake.write` permission and JSON-only kit handling. |
| SNF-ARCH-6 | Partial | Global WARN logger, no file logger, OCSP enabled; driver-level customization is not exposed. |
| SNF-AUTH-1 | Partial | Keypair is the supported 1.0 authentication path. Workload Identity is explicitly experimental and outside this release's supported scope; live authentication remains unverified for all providers. WIF passes the SDK-required `workloadIdentityProvider` (AWS default, AZURE/GCP, optional AWS outbound JWT); see docs/wif-irsa-runbook.md. |
| SNF-AUTH-2 | Implemented | Account, user, role, warehouse, database, schema, tag and session context are available; `sessionParameters` are validated and applied per statement. Live TIMEZONE, query tag, multi-statement rejection and server timeout checks passed (2026-12-08). |
| SNF-AUTH-3 | Implemented | RSA minimum size, PKCS#1 acceptance, PKCS#8 conversion, correct/wrong passphrase, credentials/file/env sources, and fingerprint are unit-tested. |
| SNF-AUTH-4 | Partial | Standard padded Base64 fingerprint matches live `DESC USER` and authenticates Snowpipe REST; already-registered second-key login passes (2026-12-08). Editor fingerprint display remains unverified. |
| SNF-AUTH-5 | Implemented | README documents `TYPE=SERVICE`, a dedicated least-privilege role, and example object grants; the palette does not alter Snowflake grants. |
| SNF-AUTH-6 | Partial | Auth-class factory failure is constructor-tested: a waiting acquire receives the original auth code and does not loop logins; Snowflake account outage/recovery remains live acceptance. |
| SNF-AUTH-7 | Implemented | Test route opens a separate connection bounded by `loginTimeoutS`, runs current user/role/warehouse query, redacts driver errors, and always destroys the connection. |
| SNF-CFG-1 | Partial | Shared pool/query/load defaults are runtime-configurable, inherited placeholders/tri-state overrides and close-budget warning are implemented; process-global driver log-level customization remains unavailable per config node. |
| SNF-Q-1 | Implemented | Node SQL is default; `msg.sqlText` requires explicit opt-in. |
| SNF-Q-2 | Implemented | Typed binds and `msg.binds`; no SQL text interpolation. |
| SNF-Q-3 | Implemented | INSERT-only array binds and row/value limits are unit-tested; live opt-in stage binding creates SYSTEM$BIND and loads the batch, while disabled stage binding rejects the oversized batch (2026-12-08). |
| SNF-Q-4 | Implemented | Per-query tag includes sanitized flow/node suffix and is capped at 2000 characters. |
| SNF-Q-5 | Implemented | Multi-statement count is fixed at 1 and additional statements are rejected. |
| SNF-Q-6 | Implemented | Output, Catch, and legacy error routing are present and constructor-tested. |
| SNF-Q-7 | Implemented | New payload contract and legacy payload preservation are present. |
| SNF-Q-8 | Implemented | Query IDs are attached to metadata and error logs when the driver provides one, including truncation errors. |
| SNF-Q-9 | Partial | Legacy success, SQL failure, empty SQL, payload preservation, timing fields, and driver types are constructor-tested. Migration is manual; production output parity remains unverified. A staging before/after comparison using the actual legacy flow is recommended. |
| SNF-LOAD-1 | Partial | Array/string/Buffer/file inputs and gzip temp files are implemented and a 10k-row NDJSON stream is tested; deployment-scale throughput remains. |
| SNF-LOAD-2 | Implemented | Unique names and non-overwriting PUT are implemented; live named, fully qualified named, and table-stage uploads pass (2026-12-08). |
| SNF-LOAD-3 | Implemented | Live NDJSON and quoted multiline CSV COPY, named file formats, result mapping, idempotency, and PURGE verified by LIST passed (2026-12-08). |
| SNF-LOAD-4 | Implemented | Live Snowpipe JWT, LOADED polling and duplicate request-ID submissions pass for locator.region and org-account identifiers; failed JSON routes to SNOWFLAKE_LOAD_FAILED (2026-12-08). Unit tests additionally cover 429 retries, partial-load failure and non-retryable HTTP 401. |
| SNF-LOAD-5 | Implemented | Compressed byte limit is checked before pool acquire, temporary files are cleaned on rejection, and a 10k-row NDJSON array is covered through the gzip stream. |
| SNF-LOAD-6 | Partial | Mocked PUT retry reuses the same generated file and Snowpipe retry reuses requestId; live cancellation/chaos and Snowflake COPY idempotency remain. |
| SNF-LOAD-7 | Implemented | Documented object grants were exercised through NODERED_DEV_SERVICE_ROLE against REDKERN_SPIKE.SPIKE; stage-binding, PUT/COPY, PURGE and Snowpipe acceptance pass. No account grants or keys were altered by the tests. |
| SNF-LOAD-8 | Implemented | Load byte/row counters and duration histogram are emitted and covered through the mocked load-node runtime. |
| SNF-POOL-1 | Implemented | SDK `retryTimeout` is passed in seconds (`max(300, loginTimeoutS)`); concurrent acquires share one factory error listener. Pool options/eviction, startup probe, late acquire and gauge transitions are tested. Live Node 24.23.0 / SDK 3.4.1 acceptance passed after 5400 seconds idle with the same Snowflake session (2026-12-08). |
| SNF-POOL-2 | Implemented | Default min is zero; README documents max × replica ceiling. |
| SNF-REL-1 | Partial | Late acquire is released after timeout and cached auth failures surface instead of pool timeout; outage behavior remains live acceptance. |
| SNF-REL-2 | Implemented | Server timeout plus client cancel grace are set per statement; live timeout and query-node close cancellation pass, with server history confirming FAILED_WITH_ERROR and cancellation error 604 (2026-12-08). |
| SNF-REL-3 | Partial | Runtime tests prove transient SELECT retries and submitted INSERT does not; full network fault matrix remains. |
| SNF-REL-4 | Implemented | Chunk mode streams with a bounded two-chunk buffer and suppresses retries after the first emitted chunk; transient post-chunk error path is constructor-tested. |
| SNF-LIFE-1 | Implemented | Constructor tests verify cancel-before-drain, destroy on cancel failure and force-clear on drain timeout. Live config close confirms server cancellation, zero pool/active resources and disconnected connections; forced close also disconnects an unreleased connection (2026-12-08). |
| SNF-LIFE-2 | Implemented | Constructor-level close test confirms active statement cancellation, `SNOWFLAKE_CANCELLED`, and connection release. |
| SNF-LIFE-3 | Partial | Config startup uses kit retries and status; live outage/recovery remains. |
| SNF-RES-1 | Partial | Stream stops at maxRows + 1 and object-result heap benchmark passes; million-row live warehouse/truncation acceptance remains. |
| SNF-RES-2 | Implemented | Chunk messages stream before query completion with bounded buffering, index/final marker, and maxRows enforcement; downstream backpressure remains unavailable in Node-RED. |
| SNF-RES-3 | Partial | NUMBER and DATE conversion is implemented; confirm all Snowflake variants in account integration. |
| SNF-SEC-1 | Implemented | Dynamic SQL is opt-in and logged as a warning. Load file input is opt-in per node and confined to config `loadFileRoots` after symlink resolution; string payloads are always data. |
| SNF-SEC-2 | Implemented | Credentials/file/env secrets are registered with kit redaction and resolved-key echo is unit-tested. Docker mounts an explicit credentialSecret; a harmless password canary was verified encrypted in flows_cred.json and absent from plaintext flow files (2026-12-08). |
| SNF-SEC-3 | Partial | SQL preview is capped at 100 characters, binds are excluded, and known secrets echoed in driver errors are redacted in output messages; review raw driver errors in live account tests. |
| SNF-SEC-4 | Implemented | README includes the service-user requirement and an example least-privilege SQL role. |
| SNF-SEC-5 | Partial | OCSP remains enabled; disabling is not exposed. |
| SNF-MET-1 | Implemented | Pool gauges refresh after asynchronous release/destroy completes. Live exhausted-pool acceptance verifies idle/in-use/waiting transitions and a queued acquire; actual Prometheus aggregation and token enforcement pass in Docker (2026-12-08). |
| SNF-MET-2 | Implemented | Actual Prometheus palette aggregation and token enforcement pass in Docker; removing the exporter activates the token-protected loopback Snowflake fallback, and the exporter was restored after acceptance (2026-12-08). |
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
| SNF-OPS-1 | Partial | Engine/peer ranges are defined; Node 22/24 full release gates, clean packed-tarball runtime/editor smokes, and hosted CI run 48150896217 (including Snowflake integration) pass. Current alpha.2 live integration and read-only checks passed locally on Node 24.23.0 (2026-12-09). Optional Snowpipe/account-format cases remain unconfigured in this run. |
| SNF-OPS-2 | Implemented | Package checks, requirement traceability, editor validation, and en-US Node-RED message/help catalogs are included in release gates. |
| SNF-OPS-3 | Partial | Mocked unit tests and the live spike suite exist; hosted Snowflake integration passed in run 48150896217 on the disposable self-hosted runner. The current alpha.2 live suite passed 13 tests on Node 24.23.0 (2026-12-09); optional Snowpipe/account-format cases remain unconfigured in this run. |
| SNF-OPS-4 | Implemented | For the supported Docker/key-pair scope, live Snowflake acceptance, Distroless deployment acceptance, the 90-minute same-session idle soak, and hosted matrix/NFR/Docker CI pass. Current alpha.2 live integration passed locally on Node 24.23.0 (2026-12-09); hosted CI run 48291008230 passed with the integration job skipped because its ephemeral runner was offline. EKS/WIF remains experimental and outside this scope. |
| SNF-NFR-1 | Implemented | `npm run test:performance` measures actual `k.onInput` dispatch, acquire/retry/query stream/type conversion, query tag/parameters, and `msg.payload`/metadata construction with a mock driver; latest full-gate p99 Node 22.23.3 0.689 ms, Node 24.21.0 0.746 ms against the 5 ms limit. Blocking CI and `prepublishOnly` run it on both majors. |
| SNF-NFR-2 | Implemented | Pinned `snowflake-sdk` 3.4.1 `Result` → `Chunk.getRows()` JSON parsing → `RowStream.externalizeRow()` benchmark. Limits: 2.5× hard cap; regression cap is 10% over per-profile Node 22 baseline (Latin 2.215×, Cyrillic 2.242×); heap after releasing `msg.payload` must return within 5% of pre-query baseline. Latest Node 22.23.3/24.21.0 runs measured Latin 2.206×/2.205× and Cyrillic 2.242×/2.242×; residual heap was 2.16%/1.76%, respectively (alpha.1, SDK 3.4.0). Re-run on SDK 3.4.1, Node 22.23.4: Latin 2.206×, Cyrillic 2.242×, residual 2.15%/0.36%. Blocking CI and `prepublishOnly` run both profiles. |

## Live spike gates

Live key-pair acceptance against REDKERN_SPIKE covers per-statement
`QUERY_TAG`, `STATEMENT_TIMEOUT_IN_SECONDS`, `MULTI_STATEMENT_COUNT`, array
binding threshold and temporary-stage binding, `PUT`/`COPY`, named file formats,
PURGE, Snowpipe REST JWT and failed-file handling. The new Distroless runtime
passed local credentialed key-pair acceptance on 2026-12-08; hosted
credentialed integration passed in run 48150896217. The local arm64, amd64,
and ppc64le OS and library scans have no unwaived HIGH/CRITICAL findings.
The current arm64 image has no Node.js package findings or tar exceptions;
three time-limited OS false-positive exceptions remain. npm CLI and its
bundled dependencies are removed from the Docker runtime, but their lockfile
advisories remain open. Module installation remains disabled.
WIF on EKS/IRSA requires its own live
acceptance before expanding support to that deployment. Snowpipe Streaming
remains outside this package scope.