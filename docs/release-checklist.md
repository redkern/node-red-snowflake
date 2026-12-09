# Release Checklist

Stable `1.0.0` is published through GitHub Actions with npm Trusted Publishing.
The `1.0.1` patch adds importable query/load examples and updates the shared kit;
publish it only through the verified release workflow after its release gates
pass.

Current deployment acceptance scope (2026-12-08): Docker, key-pair
authentication, and new flows. Workload Identity is experimental, unverified
live, and excluded from the 1.0 supported scope. Existing flows are migrated
manually and must be validated in staging; automatic migration and production
output parity are not claimed. A legacy before/after comparison is optional
for this release.
Supported-runtime checks and the real idle soak have passed. The local
Distroless image scan is clear of unwaived HIGH/CRITICAL
findings without npm vulnerability exceptions. Hosted CI passed for commit
`5d60c6d` (run 48150896217), including Snowflake integration on a disposable
self-hosted ARM64 runner with approved local egress. The one-shot runner
deregistered after the job; integration is disabled until another runner is
online. Local credentialed acceptance of the new Distroless runtime passed on
2026-12-08.
The latest hosted Docker scan (run 48262311623 on `91574b2`) found
`CVE-2026-136270` in Distroless `libc6` `2.36-9+deb12u14`. The current
Dockerfile fix overlays Debian's patched `libc6` `2.36-9+deb12u15` and
`libssl3` into the runtime. Local no-cache builds, runtime smoke tests, and
Trivy 0.77.0 scans pass on arm64, amd64, and ppc64le; hosted validation is
also passed in run 48268529583 on `93b582b`. Snowflake integration was skipped
because no ephemeral runner is online.

Latest local validation on 2026-12-09: `npm ci`; unit suite (59 passed, 0
failed, 21 environment/NFR skips); requirement/editor/package checks; memory
benchmark (Latin 2.207x, Cyrillic 2.242x, residual heap <=1.89%); performance
benchmark (mock query p99 0.531 ms); and no-cache arm64 Distroless build,
authenticated Docker smoke, and offline Trivy 0.77.0 scan. The image has no
Node.js package findings or unwaived HIGH/CRITICAL findings. Hosted CI run
48290660525 on `4f6151c` then passed the Node 22/24 × Node-RED 4.1/5 matrix,
NFR benchmarks, and Docker build/smoke/Trivy gate. Snowflake integration was
skipped because it is disabled and no self-hosted runner is online.
See [docker-deployment.md](docker-deployment.md).

## Repository gates

- [x] Initial hosted CI on release-hardening commit `496ad42` (2026-12-08, run 48111775185): Node 22/24 × Node-RED 4.1/5, NFR memory/performance, and Docker build/smoke/Trivy passed. Integration was later enabled and passed separately in run 48150896217.
- [x] Follow-up hosted CI on documentation commit `fa39d99` (2026-12-08, run 48151764253): all required matrix, NFR, and Docker checks passed; integration was intentionally disabled after its one-shot runner deregistered.
- [x] Hosted CI on release-readiness commit `73f456e` (2026-12-09, run 48258484354): Node 22/24 × Node-RED 4.1/5, both NFR benchmarks, and Docker build/smoke/Trivy passed. Snowflake integration was skipped because its enablement variable is false and no ephemeral runner is online.
- [x] Hosted CI on dependency-fix commit `e00ebd0` (2026-12-09, run 48259635341): full Node/Node-RED matrix, both NFR benchmarks, and Docker build/smoke/Trivy passed; credentialed integration remained intentionally skipped.
- [x] Upgrade checkout, setup-node, and upload-artifact actions to v7 (Node.js 24 runtime); combined matrix, NFR, and Docker CI passed in run 48261910182.
- [x] After the patched libc6 overlay, hosted CI run 48268529583 passed the Node/Node-RED matrix, NFR benchmarks, and Docker build/smoke/Trivy gates; Snowflake integration was skipped because its ephemeral runner is offline.
- [x] Local checks with Kit 1.5.0 and Snowflake SDK 3.4.1 on Node 26 (2026-12-07): 58 tests passed, live tests skipped; mock query p99 0.268 ms and memory benchmarks passed. This does not replace Node 22/24 CI or live Snowflake tests.
- [x] Local release checks after live fixes (2026-12-08) on Node 22.23.5 and 24.23.0: 59 default-suite checks passed on each (15 environment/benchmark skips), plus both explicit NFR benchmarks; editor, requirement IDs and package checks passed. Mock query p99 was 0.293/0.562 ms; Latin/Cyrillic heap ratios were 2.206x/2.242x, below 2.5x, with retained heap below 5%.
- [x] Expanded-suite release checks (2026-12-08) on Node 22.23.5 and 24.23.0: 59 passed, 0 failed, 18 environment/benchmark skips on each; explicit memory/performance benchmarks and editor/requirement/package checks passed. Node 22 additionally passed the idle-timeout regression in the full gate; Node 24 passed it in all 20 targeted runtime tests.
- [x] Final pool-metric/lifecycle release checks (2026-12-08) on Node 22.23.5 and 24.23.0: 59 passed, 0 failed, 21 environment/benchmark skips on each; explicit NFR benchmarks and editor/requirement/package gates passed. Mock query p99 was 0.748/0.248 ms; Latin/Cyrillic heap ratios were 2.206x/2.242x, with retained heap below 5%.
- [x] Node.js 22 and 24 unit suites.
- [x] Node-RED 4.1.16 and 5.0.8 runtime smoke on Node.js 22; all three nodes registered and custom SVG routes returned 200.
- [x] Unit/runtime tests for key validation, credentials/file/env loading, pool startup/auth/late-acquire/force-close, query retry/error/chunks/deploy cancel, load PUT/COPY retry/result/metrics/limits/cleanup, and mocked Snowpipe JWT/REST/history retry.
- [x] SNF requirement ID and editor/package checks.
- [x] Node-RED en-US message catalog and help entries for config/query/load nodes.
- [x] Clean Node-RED 5 runtime loads all three node types, en-US catalog, and both icon endpoints.
- [x] Node-RED 4.1.16 and 5.0.8 browser smoke: palette nodes, Query/Load editor tabs and fields, config-node General/Session/Pool/Defaults, and Test connection control verified without deploying temporary flows.
- [x] 1.0.0-alpha.2 packed tarball runtime smoke on Node 22.23.4 with Node-RED 4.1.18 and 5.0.10: all three node types registered, icon routes 200.
- [x] alpha.2 tarball smoke on Node 24.22.3 with Node-RED 4.1.18 and 5.0.10 (adminAuth on): three node types, en-US catalog, icons 200, admin test route 401 without auth. Playwright editor smoke on both: palette query/load, Query tabs General/Reliability/Advanced, Load tabs General/Options/Reliability with `inputKind` (default Data) and Snowpipe field toggling, config tabs General/Session/Pool/Defaults with Test connection, `sessionParameters`, `loadFileRoots`. Previous alpha.1 evidence: packed tarball installed in clean Node-RED 4.1.16 and 5.0.8 user directories; runtime/editor, both palette node types, and SVG routes passed on Node 22.23.3 and 24.21.0.
- [x] Hosted GitHub Actions workflow matrix defined and passed: Node 22/24 × Node-RED 4.1/5, NFR benchmarks (memory, performance) on each Node.js version, and Docker scan; latest full run 48261910182. Credentialed integration separately passed in run 48150896217. Workflow files are `.github/workflows/ci.yml` and `release.yml`.
- [x] Live spike suite, WIF runbook and smoke flow, legacy comparison script, publishing guide written (docs/live-spike.md, docs/wif-irsa-runbook.md, docs/legacy-migration-check.md, docs/publishing.md).
- [x] Local footprint measured: npm tarball 42.4 KB (2026-11-25); local source tree 316 MB (node_modules 314 MB). Snowflake SDK 5.9 MB, kit 232 KB. Distroless runtime image: 96.6 MB arm64, 97.1 MB amd64.
- [x] `npm audit --omit=dev --omit=peer` reports 0 vulnerabilities for the palette's own tree (snowflake-sdk 3.4.1, kit 1.1.0, lockfile refreshed 2026-11-21). Remaining advisories belong to the Node-RED peer tree (bundled `npm`, `body-parser`, `multer`) and are the host image's responsibility.
- [x] Upgrade Node-RED Registry's direct tar dependency to 8.1.5. The local arm64 no-cache build, authenticated Docker smoke, and offline Trivy 0.77.0 HIGH/CRITICAL gate pass without npm exceptions. The build patches Registry 5.0.10's two eager npm lookups and removes npm CLI plus its bundled dependencies from the production image; smoke verifies Node-RED starts and POST/DELETE `/nodes` return 404. Hosted CI run 48290660525 passed the full supported Node/Node-RED matrix, NFR, and Docker gates; credentialed integration was skipped because the runner is offline.
- [x] Reassessed deployment audit evidence (2026-12-09): `npm audit` on the build lockfile still reports 16 entries (2 high, 14 moderate) because it includes npm CLI 12.2.3 used by `npm ci`. That CLI and its bundled dependency tree are removed from the shipped image. Trivy's full scan finds no Node.js package vulnerabilities and no unwaived HIGH/CRITICAL findings; Debian has 43 MEDIUM and 22 LOW package records.
- [x] Validate the current working tree locally (2026-12-09): `npm ci`, 59 unit tests, requirement/editor/package checks, both explicit NFR benchmarks, no-cache arm64 Docker build, authenticated container smoke, and offline Trivy scan all pass. This does not replace the required hosted matrix and Docker CI.
- [x] Historical Debian-based image scan with Trivy 0.77.0: package updates removed six fixable HIGH OS findings (OS HIGH 22 to 16, MEDIUM 115 to 110; library HIGH 66 to 65), but other findings remained. That image passed real Snowflake acceptance and was later replaced because the remaining scan findings blocked release.
- [x] Resolve the former Debian runtime OS findings by promoting the locally validated Distroless runtime in the root Dockerfile. Offline Trivy 0.77.0 scans on arm64, amd64, and ppc64le report no unwaived HIGH/CRITICAL findings.
- [x] Validate Docker gates locally: no-cache build, credential-free offline container smoke, and digest-pinned offline Trivy scan with exact package/version exceptions. The smoke and scan pass on arm64, amd64, and ppc64le; hosted Docker build, smoke, and scan passed in run 48111775185.
- [x] Credentialed acceptance of the new Distroless runtime (2026-12-08): isolated container authenticated with key-pair credentials, the connection-test API verified the configured service role/warehouse, the bootstrap query node completed a real read-only SELECT on REDKERN_SPIKE.SPIKE, and token-protected metrics passed. Existing containers were not changed.
- [x] Credentialed acceptance of the tar 8 / no-npm Distroless runtime (2026-12-09): a no-cache arm64 image built from commit `3ccb9ca` authenticated with key-pair credentials in an isolated container, verified the configured role and warehouse, and completed a fresh read-only identity query. Authenticated Prometheus metrics, encrypted stored credentials, non-root/read-only execution, and loopback-only ports passed. The temporary container and volume were removed; the existing deployment was not changed. The hosted Snowflake integration job remains separately skipped.
- [x] Evaluate the separately approved Debian 13 candidate without switching the deployment: offline and real Snowflake/metrics/credential acceptance passed, but the same scan database reported OS 0 CRITICAL / 46 HIGH versus patched Debian 12's 1 CRITICAL / 16 HIGH. Library findings were unchanged. Candidate not promoted; this does not close the vulnerability gate.
- [x] Palette production dependency audit (2026-12-08): `npm audit --omit=dev --omit=peer` reports 0 vulnerabilities; this excludes the deployment's Node-RED peer tree.

- [x] Pre-production code review (2026-11-21) fixed: load-node arbitrary local file read, `retryTimeout` unit bug, ignored `sessionParameters`, Snowpipe JWT account identifier/expiry, 5xx `PublicError` misuse in admin/metrics routes, pool gauge label collisions, per-acquire factory listeners.
- [x] Initialize the git repository (2026-11-25), configured for `redkern/node-red-snowflake`. First commit: 51 files, 12995 insertions. GitHub Private Vulnerability Reporting is enabled.
- [x] Enable Dependabot alerts/updates, secret scanning and push protection (2026-12-09); no existing secret-scanning alerts were found.

## Snowflake account gates

- [x] Read-only live checks (2026-12-07): key-pair login, parameterized SELECT, numeric conversions, query IDs and per-statement TIMEZONE through the config and query nodes passed with SDK 3.4.1 and Kit 1.5.0 on Node 26. Workload Identity is experimental and excluded from this release's supported scope.
- [x] SPIKE-2 (2026-12-08): pinned SDK live checks passed for per-query `QUERY_TAG`, server `STATEMENT_TIMEOUT_IN_SECONDS`, `MULTI_STATEMENT_COUNT`, and per-statement `TIMEZONE`.
- [x] SPIKE-1/7/8: Live login, fingerprint, negative-key classification and login using the already registered second RSA key passed (2026-12-08); no account keys were changed.
- [x] Workload Identity is explicitly labeled experimental in the config editor, README, and runbook; live EKS/IRSA validation is not claimed and is not required for the 1.0 Docker/key-pair scope.
- [x] SPIKE-4/11: Array-bind cap rejects an oversized batch; opt-in stage binding creates SYSTEM$BIND and loads the same batch, verified live.
- [x] SPIKE-5/10/12: Live CSV/NDJSON COPY, idempotency, allowed-file handling, qualified named and table stages, named file format, PURGE and local cleanup passed.
- [x] SPIKE-6/13: Live Snowpipe JWT for both account identifier formats, duplicate request-ID submissions, LOADED polling and failed-file error routing passed; partial-load routing is additionally unit-tested.
- [x] SPIKE-2/3: Server-side statement timeout and query-node close cancellation pass; server history confirms cancellation error 604.
- [x] SPIKE-9 (2026-12-08, Node 24.23.0, SDK 3.4.1): Real 5400-second idle wait passed; the subsequent borrow used the same Snowflake session (`sameSession: true`, `ok: true`). Run completed at 14:33:27 UTC.
- [x] SPIKE-14/15: Live config-level close cancels the running statement on the server, drains the pool and leaves no active/pooled connections; forced close disconnects an unreleased connection after its drain timeout.
- [x] SPIKE-16: Live idle/in-use/waiting gauges reflect a saturated pool, queued acquire and completed asynchronous release.
- [x] Docker acceptance: actual Prometheus palette aggregates Snowflake and runtime metrics with token enforcement; removing it enables the token-protected loopback fallback; exporter restored after the check.
- [x] Migration is manual; validate each migrated flow in staging. Offline compatibility tests cover legacy success, SQL failure, and empty-SQL behavior, but no production output parity is claimed (docs/legacy-migration-check.md).

Live evidence on 2026-12-08 against `REDKERN_SPIKE.SPIKE` on Node 22.23.5 and 24.23.0 with OCSP checks enabled: 11 checks passed, 0 failed, 2 skipped on each (second-key rotation and long-idle). Confirmed Test connection and fingerprint vs `DESC USER`, numeric/date/variant conversions, INSERT array binds, server timeout and cancellation (history error 604), NDJSON and quoted multiline CSV PUT/COPY, COPY idempotency, local temp cleanup, allowed-file enforcement, and Snowpipe `LOADED` with both locator.region and org-account identifiers. Later expanded runs closed stage binding, stage types, PURGE, metrics, and hosted integration gates; WIF is experimental and production legacy-flow comparison is deferred outside this release's scope.

Expanded live suite on Node 24.23.0 (2026-12-08): 15 passed, 0 failed, 1
skipped (the separately executed 90-minute idle test). This run includes the
already-registered second key, actual temporary-stage binding, qualified named
and table stages, named file formats, PURGE, duplicate Snowpipe request IDs and
terminal failed-file error routing. Docker Prometheus and credential-encryption
acceptance also passed separately. Workload Identity remains unverified and
experimental; hosted integration later passed in run 48150896217.

Final expanded suite on Node 22.23.5 and 24.23.0: 18 passed, 0 failed, 1
skipped on each (the separately executed 90-minute idle test). The final runs
also include config-level drain, forced-close and exact live pool-gauge
transitions. No account keys or grants were changed.

The separate Node 24.23.0 idle run then passed its single test with no skips or
failures, after the full 5400-second wait and with the same Snowflake session.
This closes the idle gate, not the deployment dependency audit; hosted
integration later passed in run 48150896217.

## Performance and security gates

- [x] NFR-1: mock query-path p99 below 5 ms on Node 22/24 (re-run 2026-11-21 on Node 22.23.4 with SDK 3.4.1/kit 1.1.0: 0.371 ms); benchmark covers acquire/retry, query streaming, type conversion, tag/execute parameters and msg payload/metadata construction.
- [x] NFR-2 benchmark: pinned SDK 3.4.1 row streaming/externalization (re-run 2026-11-21 on Node 22.23.4: Latin 2.206×, Cyrillic 2.242×, residual heap 2.15%/0.36%), Latin and Cyrillic profiles, 2.5× cap, 10% regression guard from Node 22 per-profile baselines, and ≤5% retained-heap check after releasing `msg.payload`; Node 22.23.3 and 24.21.0 pass. Blocking CI runs both supported Node majors.
- [x] Unit-test secret redaction for resolved keys echoed by a mock driver error.
- [x] Docker credentials policy: secret-mounted credentialSecret encrypts a harmless test password in flows_cred.json; plaintext flow and credentials files do not expose the canary. Real negative-key and load failure errors were observed in the live suite; local unit tests cover resolved-key redaction.
- [x] Hosted Snowflake integration on commit `5d60c6d` (2026-12-08, run 48150896217): the suite passed on a disposable self-hosted Linux ARM64 runner using the locally approved egress. Optional Snowpipe/account-format cases were skipped because `SNOWFLAKE_TEST_PIPE` and `SNOWFLAKE_TEST_ACCOUNT_ALT` are not configured. The one-shot runner deregistered and `SNOWFLAKE_INTEGRATION_ENABLED` is now `false` to prevent future jobs queuing without a runner.
- [x] Push the approved release-hardening commit and run hosted CI (commit `5d60c6d`, run 48150896217; matrix, Docker, and Snowflake integration passed).
- [x] Patch Node-RED's vulnerable peer `ws@7.5.13` to `7.5.14` in the root test lock, matching the Docker runtime; preserve MQTT's compatible `ws@8.x`. The palette's own production dependency audit remains at zero findings.
- [x] Recheck Dependabot after the Registry tar 8.1.5 update (2026-12-09): 56 records remain open (44 HIGH `tar`, 12 MODERATE `glob`, `minimatch`, and `tar`) across both lockfiles. The matching versions are bundled in npm CLI, which is excluded from the Docker runtime; the Registry's separate `tar` is 8.1.5.
- [x] Accept the shared Node-RED/npm CLI lockfile alerts for the supported Docker scope (2026-12-09): the 56 Dependabot alerts are transitive dependencies also present in Node-RED peer trees; `npm audit --omit=dev --omit=peer` reports zero palette dependency findings. Bundled npm CLI is removed from the shipped Docker image and module-install routes remain disabled. Alerts remain open in GitHub, not dismissed or claimed fixed; reassess before enabling module installation or changing the deployment model. The runtime image's three OS false-positive exceptions must be re-reviewed before 2027-03-08.

## Publishing

- [x] Exact `1.0.1` patch candidate validation (2026-12-09): `npm run check:release` passed (59 unit tests, memory/performance benchmarks, requirement/editor/package checks); the package test verifies both functional nodes appear in the packaged `examples/` flows. Kit 1.5.1 and SDK 3.4.1 are pinned.
- [x] Exact stable `1.0.0` candidate validation (2026-12-09): `check:release` passed (59 unit tests, memory/performance benchmarks, requirement/editor/package checks); `npm audit --omit=dev --omit=peer` reported 0 palette findings. The clean arm64 Docker build, authenticated offline smoke, and pinned offline Trivy HIGH/CRITICAL gate passed. No implementation code changed from the separately validated alpha.2 build: live Snowflake integration passed 13 tests with 0 failures and 6 optional skips, read-only integration passed 2/2, and the credentialed image acceptance passed. The stable bump changes package version and release documentation only.
- [x] Exact `1.0.0-alpha.2` release gates rerun locally on 2026-12-09: `check:release` passed (59 unit tests, memory/performance benchmarks, requirement/editor/package checks); `npm audit --omit=dev --omit=peer` reported 0 palette findings. On Node 24.23.0, live Snowflake integration passed 13 tests with 0 failures and 6 optional skips; the read-only suite passed 2/2. A clean arm64 Docker build passed authenticated smoke, offline Trivy HIGH/CRITICAL scan, and isolated credentialed acceptance for key-pair connection, identity query, protected metrics, credential encryption, non-root/read-only execution and loopback ports. Optional skips were Snowpipe/account-format, second-key path and long-idle; prior live evidence exists for second-key and long-idle. No credentials were printed.
- [x] Local candidate gates are complete for the documented Docker/key-pair scope. Hosted CI run 48291008230 passed matrix, NFR and Docker gates for `3ccb9ca`; its Snowflake integration job was skipped because the ephemeral runner was offline. The separately hosted integration had passed earlier in run 48150896217, and current alpha.2 integration passed locally. No code change since the hosted-tested commit requires a new hosted build.
- [x] Bootstrap entry created on npm: `0.0.1-bootstrap` published under `next` by run 48339966981 after npm rejected `0.0.0-stage` with E403. npm processed the accepted publish asynchronously; the first workflow's immediate visibility check failed, and npm initialized both `latest` and `next` to the placeholder.
- [x] Match npm Trusted Publisher exactly: workflow filename `release.yml`, environment `npm`, direct publish enabled. The former filename mismatch (`publish.yml`) caused E404. Keep manual tag retries guarded so the release tag is not moved.
- [x] Publish `1.0.0` through the OIDC release workflow (run 48363969829); the workflow publish step succeeded and the v1.0.0 GitHub release is published. The `next` dist-tag was subsequently pointed at 1.0.0 by run 48366682241.
- [ ] Remove and revoke `NPM_BOOTSTRAP_TOKEN` after confirming Trusted Publisher; verify the stable OIDC release provenance before considering the publishing gate complete.
- [x] Configure the dedicated integration secrets and run the suite using the disposable self-hosted runner (run 48150896217). Re-enable `SNOWFLAKE_INTEGRATION_ENABLED` only when a runner labeled `snowflake-egress` is online.
- [ ] Set `ENABLE_NPM_PUBLISH=true` only for an approved GitHub release after all gates pass.
- [ ] Publish `1.0.1` through the OIDC release workflow after hosted CI passes; inspect provenance and install the tarball in clean Node-RED 4.1 and 5 user directories to verify all three nodes.