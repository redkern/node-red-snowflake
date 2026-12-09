# Docker deployment and acceptance

The current acceptance target is Docker, key-pair authentication, and new flows.
EKS/WIF remains experimental and unverified. Migrate legacy flows manually
and validate them in staging; production output parity is not claimed.

**Not production-approved yet:** the non-root Distroless image passes local
smoke tests and the offline HIGH/CRITICAL Trivy gate on arm64, amd64, and
ppc64le. The Registry's direct `tar` dependency now uses 8.1.5; the local
arm64 no-cache build, authenticated smoke, and offline Trivy gate pass without
any npm vulnerability exceptions. The build-time lockfile still includes npm
CLI 12.2.3 and reports 16 vulnerabilities (2 high, 14 moderate), but the
production image patches Node-RED Registry's eager npm lookup and removes npm
and its bundled dependencies. The full image scan reports no Node.js package
vulnerabilities. Module installation remains disabled and its routes are
tested as unreachable. Hosted
release-commit CI, including Snowflake integration, passed for commit `5d60c6d`
in run 48150896217. The integration used a disposable self-hosted runner with
approved egress, restricted to pushes on `main`; the runner deregistered after
the job and the enablement variable is now false. On 2026-12-08 the Distroless
runtime passed local credentialed key-pair acceptance, including the Node-RED
connection test and a real bootstrap query against `REDKERN_SPIKE.SPIKE`.

## Image

Build from the source checkout; the npm palette package does not install these
Docker deployment assets into Node-RED.

The root Dockerfile builds on an immutable Node 24.23.0 Debian image and a
separate [deployment lockfile](../docker/package-lock.json), then copies only
the app, Node runtime, and runtime libraries into digest-pinned Distroless
`cc-debian12` images for amd64, arm64, and ppc64le. Node-RED 5.0.10,
Prometheus 1.0.1, and the local Snowflake palette are installed with `npm ci`.
The builder installs the current Debian security `libssl3` and copies its
runtime files and matching package metadata into the final image. The runtime
contains no shell
or package manager. The image contains no Snowflake keys, editor password,
metrics tokens, or credential-encryption key.

Both builder and runtime bases are digest-pinned. Release builds must bypass
the layer cache to fetch current Debian security updates. OS package versions
can consequently change between builds; record the resulting image ID and scan
report for each release.

The deployment uses scoped overrides for Node-RED's `ws` (7.5.14), registry tar
(8.1.5), and npm CLI (12.2.3). Registry 5.0.10 eagerly resolves npm's package
metadata while loading, even though its installer routes are disabled. The
version-pinned [build patch](../docker/disable-registry-installer-cli.js)
removes those two eager lookups and directs any accidental installer invocation
to a nonexistent CLI path. The image then removes the npm CLI and its bundled
dependencies after `npm ci`; the builder retains npm to install the locked
packages. The Docker smoke verifies Node-RED starts without npm, palette nodes
load, and authenticated POST/DELETE `/nodes` requests return 404. Re-enabling
module installation requires revisiting this patch and restoring a compatible
Registry/tar/npm toolchain.

The deployment accepts that tar 8.1.5 is incompatible with Node-RED 5.0.10's
archive extraction contract (`tar.x(...).on(...).end(buffer)`). The registry's
module-install route therefore must remain disabled: its smoke test verifies
that authenticated POST and DELETE requests under `/nodes` return 404. The
runtime continues to start and serve the Snowflake palette; installing or
removing Node-RED modules through the editor is intentionally unsupported.
Node-RED 5.0.10 does not register its authenticated `POST /nodes` installer
route when `externalModules.palette.allowInstall` is false; archive upload and
runtime dependency auto-install are also disabled. Docker admin middleware
also returns 404 for POST and DELETE under `/nodes`, preventing both package
installation and npm-based removal through the admin API. The Docker smoke
test verifies the settings and both authenticated routes return 404.
The same file records narrowly scoped exceptions for three verified
component-level false positives: Debian Bookworm zlib does not build MiniZip,
the image lacks `systemd-homed`, and it lacks Perl `Archive::Tar`. Each exception
expires for review. The former Debian-image HIGH OS findings (gzip,
ncurses/infocmp, util-linux/mount, and libacl) are no longer in the runtime
image. Local arm64, amd64, and ppc64le scans have no unwaived HIGH or CRITICAL
findings. The latest full arm64 scan has no Node.js package findings; its
remaining unignored findings are Debian MEDIUM/LOW records. Hosted
release-commit CI passed in run 48111775185. Evidence: Debian's
[CVE-2023-45853 tracker](https://security-tracker.debian.org/tracker/CVE-2023-45853)
states that MiniZip is not built from Bookworm's zlib;
[CVE-2026-16742](https://security-tracker.debian.org/tracker/CVE-2026-16742)
affects systemd-homed, absent from the image; and
[CVE-2026-9538](https://security-tracker.debian.org/tracker/CVE-2026-9538)
affects Perl Archive::Tar, which is not installed.

## Private configuration

Create a local `.env.docker` (ignored by git). Set account/user/role/warehouse
and absolute paths to existing private files, for example:

```dotenv
SNOWFLAKE_ACCOUNT=your-account-identifier
SNOWFLAKE_USER=your-service-user
SNOWFLAKE_ROLE=your-service-role
SNOWFLAKE_WAREHOUSE=your-warehouse
SNOWFLAKE_DATABASE=REDKERN_SPIKE
SNOWFLAKE_SCHEMA=SPIKE
SNOWFLAKE_PRIVATE_KEY_FILE=/absolute/private/key.p8
NODE_RED_ADMIN_PASSWORD_HASH_FILE=/absolute/private/admin-password-hash
NODE_RED_CREDENTIAL_SECRET_FILE=/absolute/private/credential-secret
PROMETHEUS_METRICS_TOKEN_FILE=/absolute/private/prometheus-token
SNOWFLAKE_METRICS_TOKEN_FILE=/absolute/private/snowflake-token
```

Keep the files outside the repository and restrict their permissions. The
password-hash file must contain a bcrypt hash, not a plaintext editor password.
Use separate, cryptographically random printable secrets for encryption and
the two metrics endpoints (at least 32 characters). Preserve the encryption
secret with backups: replacing it makes existing credentials unreadable.
The supplied key-pair example expects an unencrypted PEM key protected by its
read-only secret mount and filesystem permissions.
On Linux, file-backed Compose secrets must be readable by the runtime UID
1000; use appropriate ownership or narrowly scoped ACLs. Compose does not
remap ownership/mode for these bind-mounted files. Do not make keys
world-readable to work around a permission error.

The role needs USAGE on the warehouse/database/schema and the object-level
rights required by the deployed flows. The bootstrap flow does not create
Snowflake objects or grant privileges.

## Run

```sh
docker compose --env-file .env.docker -p redkern-snowflake build --pull --no-cache
docker compose --env-file .env.docker -p redkern-snowflake up -d --wait
docker compose --env-file .env.docker -p redkern-snowflake ps
docker compose --env-file .env.docker -p redkern-snowflake logs --tail 50
```

Defaults:

- Editor: `http://127.0.0.1:18889`, username `admin` (overridable).
- Prometheus: `http://127.0.0.1:19550/redkern/prom/metrics`, Bearer token required.
- `/data`: named persistent volume for flows and encrypted credentials.
- Non-root process, read-only root filesystem, writable temporary filesystem,
  dropped Linux capabilities and no privilege escalation.
- Runtime palette installation/update/upload and function-module installation
  are disabled. Rebuild the locked image to update dependencies.
- No HTTP-in flow endpoints are enabled. Publish only through a TLS reverse
  proxy with an explicitly reviewed access policy if remote access is needed.

The bootstrap flow has a manual "Check Snowflake" inject node and a Prometheus
exporter. It records the query result in the tab's `snowflakeResult` context.
There is no automatic warehouse query on startup beyond connection readiness.
The healthcheck verifies the editor listener, not Snowflake query success.

The Snowflake fallback is loopback-only inside the container on port 9553 and
requires its own token. It is not published to the host. The Prometheus palette
aggregates Snowflake metrics at the exported endpoint.

Use `docker compose ... down` to stop this project. Do not add `--volumes`
unless intentional deletion of its persisted flows and credentials is desired.

## Container CI gates

Run the credential-free container acceptance check after building:

```sh
node scripts/smoke-docker.js redkern-snowflake:acceptance
```

The check generates isolated credentials and named volumes, preserves an
existing empty flow file, and starts the actual image with no network access.
It verifies editor authentication, palette registration and admin route
behavior, non-root/read-only execution and dropped capabilities. It removes
its container and volumes afterward; it does not touch the running deployment
or use Snowflake keys. It does not replace credentialed Snowflake acceptance.

The CI Docker job builds without cache, runs this smoke, then uses
digest-pinned Trivy 0.77.0. Only its public database download has network access;
the actual image scan runs with `--network none`, with no project/SBOM upload.
The gate rejects every HIGH or CRITICAL OS/library finding except the
version-/package-scoped, expiring, evidence-backed entries in
[`.trivyignore.yaml`](../.trivyignore.yaml); `--show-suppressed` retains those
findings in the report. The remaining unwaived OS findings keep CI red.

## Verified on 2026-12-08

- Actual container key-pair Test connection and SELECT against REDKERN_SPIKE.
- Editor API rejects unauthenticated access.
- Prometheus requires a token and includes Snowflake and runtime metrics.
- Without the exporter, the loopback Snowflake fallback rejects a missing token
  and serves metrics with its token; the exporter was restored afterward.
- A disconnected test node's harmless password canary was encrypted in
  `flows_cred.json` and absent from plaintext flow files; the node was removed.
- Container runs as UID 1000, with a read-only root filesystem and loopback-only
  published ports.
- The final palette live suites on Node 22.23.5 and 24.23.0 passed 18 checks
  each, with only the separately executed idle soak skipped. Config drain,
  forced-close disconnection and exact idle/in-use/waiting pool gauges passed.
- The separate Node 24.23.0 / SDK 3.4.1 idle test passed after the full
  5400-second wait, reusing the same Snowflake session (completed 14:33:27 UTC).
- Historical Debian-based image scan on linux/arm64, Debian 12.15: before exceptions, the raw
  report had 1 CRITICAL and 16 HIGH OS package findings, plus 65 HIGH findings
  for three copies of `tar`. The scoped exceptions suppressed the 22 tar CVEs
  and four confirmed component-level OS false-positive records; 13 HIGH OS
  package records across four CVEs remain unwaived. Package records are not
  unique CVEs.
- Historical: Registry tar 7.5.24 passed the exact streaming extraction API
  used by Node-RED. The current runtime deliberately uses tar 8.1.5 with
  module installation disabled.
- Hosted Snowflake integration passed in run 48150896217 on the disposable
  self-hosted Linux ARM64 runner. Snowpipe-specific tests were skipped because
  the optional pipe and alternate account secrets are not configured. The
  earlier Debian-based image passed the real Snowflake/metrics/encrypted-
  credentials acceptance after deployment.
- The new Distroless runtime passed isolated credentialed acceptance on
  2026-12-08: key-pair connection test verified the expected service role and
  warehouse, the bootstrap Snowflake query returned a REDKERN_SPIKE result,
  and the Prometheus endpoint rejected missing authorization and served
  metrics with its token. The test used a separate container, volume, and
  loopback ports; the existing deployment was not changed.
- The updated local Trivy 0.77.0 scan on 2026-12-09 passed the HIGH/CRITICAL
  gate for the production arm64 image without npm exceptions. The full scan
  reported no Node.js package vulnerabilities; Debian results included 43
  MEDIUM and 22 LOW package records. No HIGH/CRITICAL OS findings remain. The
  local
  credential-free smoke passed on arm64, amd64, and ppc64le. Hosted CI passed
  in run 48150896217, including the Snowflake integration suite on the
  self-hosted runner.

## Debian 13 candidate assessment

An isolated candidate used
`node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143`,
the same Debian package-update step, and the same locked application packages.
It passed the offline authenticated container smoke and separate real
Snowflake query, Prometheus/fallback and credential-encryption acceptance.
The working deployment was not switched.

Scanning Debian 13.8 with the same offline database reported no OS CRITICAL
findings but 46 HIGH, compared with 1 CRITICAL and 16 HIGH in the earlier
patched Debian 12.15 image. Library findings were unchanged at 65 HIGH and 13
MEDIUM. That candidate was not promoted; the production Dockerfile now uses
the lower-finding, locally verified Distroless Debian 12 runtime. These are
findings per package/advisory, not unique CVE counts or a completed
exploitability/risk assessment.

Remaining release blockers must be tracked in [release-checklist.md](release-checklist.md);
none are waived by this deployment example.
