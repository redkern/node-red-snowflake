# Release Checklist

The package stays on an alpha version until every required acceptance gate below is evidenced. Do not publish `1.0.0` by setting `ENABLE_NPM_PUBLISH` before the production gates are complete.

## Repository gates

- [x] Node.js 22 and 24 unit suites.
- [x] Node-RED 4.1.16 and 5.0.8 runtime smoke on Node.js 22; all three nodes registered and custom SVG routes returned 200.
- [x] Unit/runtime tests for key validation, credentials/file/env loading, pool startup/auth/late-acquire/force-close, query retry/error/chunks/deploy cancel, load PUT/COPY retry/result/metrics/limits/cleanup, and mocked Snowpipe JWT/REST/history retry.
- [x] SNF requirement ID and editor/package checks.
- [x] Node-RED en-US message catalog and help entries for config/query/load nodes.
- [x] Clean Node-RED 5 runtime loads all three node types, en-US catalog, and both icon endpoints.
- [x] Node-RED 4.1.16 and 5.0.8 browser smoke: palette nodes, Query/Load editor tabs and fields, config-node General/Session/Pool/Defaults, and Test connection control verified without deploying temporary flows.
- [x] 1.0.0-alpha.2 packed tarball runtime smoke on Node 22.23.4 with Node-RED 4.1.18 and 5.0.10: all three node types registered, icon routes 200.
- [x] alpha.2 tarball smoke on Node 24.22.3 with Node-RED 4.1.18 and 5.0.10 (adminAuth on): three node types, en-US catalog, icons 200, admin test route 401 without auth. Playwright editor smoke on both: palette query/load, Query tabs General/Reliability/Advanced, Load tabs General/Options/Reliability with `inputKind` (default Data) and Snowpipe field toggling, config tabs General/Session/Pool/Defaults with Test connection, `sessionParameters`, `loadFileRoots`. Previous alpha.1 evidence: packed tarball installed in clean Node-RED 4.1.16 and 5.0.8 user directories; runtime/editor, both palette node types, and SVG routes passed on Node 22.23.3 and 24.21.0.
- [x] Hosted GitHub Actions CI matrix: Node 22/24 × Node-RED 4.1/5, NFR benchmarks (memory, performance) on each Node.js version, and optional snowflake-integration job gated on repository variable. Workflows in `.github/workflows/ci.yml` and `publish.yml`.
- [x] Live spike suite, WIF runbook and smoke flow, legacy comparison script, publishing guide written (docs/live-spike.md, docs/wif-irsa-runbook.md, docs/legacy-migration-check.md, docs/publishing.md).
- [x] Local footprint measured: npm tarball 42.4 KB (2026-11-25); local source tree 316 MB (node_modules 314 MB). Snowflake SDK 5.9 MB, kit 232 KB. No deployment-image baseline established yet.
- [x] `npm audit --omit=dev --omit=peer` reports 0 vulnerabilities for the palette's own tree (snowflake-sdk 3.4.1, kit 1.1.0, lockfile refreshed 2026-11-21). Remaining advisories belong to the Node-RED peer tree (bundled `npm`, `body-parser`, `multer`) and are the host image's responsibility.
- [ ] Re-run and review `npm audit` against the actual deployment image and its exact Node-RED/runtime dependencies.

- [x] Pre-production code review (2026-11-21) fixed: load-node arbitrary local file read, `retryTimeout` unit bug, ignored `sessionParameters`, Snowpipe JWT account identifier/expiry, 5xx `PublicError` misuse in admin/metrics routes, pool gauge label collisions, per-acquire factory listeners.
- [x] Initialize the git repository (2026-11-25), configured for `redkern/node-red-snowflake`. First commit: 51 files, 12995 insertions. GitHub Private Vulnerability Reporting pending push to GitHub.

## Snowflake account gates

- [ ] SPIKE-2: Run the pinned SDK spike for per-query `QUERY_TAG`, `STATEMENT_TIMEOUT_IN_SECONDS`, `MULTI_STATEMENT_COUNT`, and config `sessionParameters` (e.g. `TIMEZONE`) applied per statement.
- [ ] SPIKE-1/7/8: Verify key-pair service-user login, key rotation, fingerprint against `DESC USER`, and auth error classification.
- [ ] Verify WIF login from EKS with IRSA (docs/wif-irsa-runbook.md).
- [ ] SPIKE-4: Verify array binding threshold and stage binding behavior/privileges.
- [ ] SPIKE-5/10: Verify PUT/COPY idempotency, CSV/NDJSON formats, all supported stage paths, purge, and cleanup on failure.
- [ ] SPIKE-6: Verify Snowpipe JWT with both org-account and locator.region account formats, `insertFiles`, duplicate request behavior, load history polling, and failure statuses.
- [ ] SPIKE-2/3/9: Verify server-side statement timeout, explicit cancellation, redeploy drain/force-close, and long-idle pool borrow.
- [ ] Verify metrics through the production Prometheus palette and token-protected fallback endpoint.
- [ ] Compare legacy migration flow outputs on success, SQL error, and empty SQL (docs/legacy-migration-check.md).

## Performance and security gates

- [x] NFR-1: mock query-path p99 below 5 ms on Node 22/24 (re-run 2026-11-21 on Node 22.23.4 with SDK 3.4.1/kit 1.1.0: 0.371 ms); benchmark covers acquire/retry, query streaming, type conversion, tag/execute parameters and msg payload/metadata construction.
- [x] NFR-2 benchmark: pinned SDK 3.4.1 row streaming/externalization (re-run 2026-11-21 on Node 22.23.4: Latin 2.206×, Cyrillic 2.242×, residual heap 2.15%/0.36%), Latin and Cyrillic profiles, 2.5× cap, 10% regression guard from Node 22 per-profile baselines, and ≤5% retained-heap check after releasing `msg.payload`; Node 22.23.3 and 24.21.0 pass. Blocking CI runs both supported Node majors.
- [x] Unit-test secret redaction for resolved keys echoed by a mock driver error.
- [ ] Review real Snowflake driver error text and deployment `flows_cred` policy in the live integration run.
- [ ] Run the credentialed integration workflow with a dedicated least-privilege service user.

## Publishing

- [ ] Manual first publish to the `next` tag, then configure npm trusted publishing (docs/pre-publishing-checklist.md, docs/publishing.md).
- [ ] Set repository variable `SNOWFLAKE_INTEGRATION_ENABLED=true` and configure the dedicated integration secrets (docs/integration-setup.md).
- [ ] Set `ENABLE_NPM_PUBLISH=true` only for an approved GitHub release after all gates pass.
- [ ] Publish a release tag matching `package.json`, inspect npm provenance, install the tarball in a clean Node-RED 4.1 and 5 user directory, and verify all three nodes.