# Pre-Publishing Checklist

This document ensures all prerequisites are met before the npm bootstrap and first stable publish of `@redkern/node-red-snowflake`.

## Before Any Publish (One-Time Setup)

### 1. npm Account & 2FA

- [ ] npm account created with 2FA enabled
- [ ] `@redkern` scope exists under your npm account
- [x] One-time bootstrap token is stored as the `NPM_BOOTSTRAP_TOKEN` secret in the GitHub `npm` environment; never put it in source control or chat
- [ ] Team members who approve releases are known

### 2. GitHub Repository

- [x] Repository created at `github.com/redkern/node-red-snowflake`
- [x] Repository visibility set to **public**
- [x] Default branch is `main`
- [x] `main` is protected against force-push and deletion. Direct pushes remain allowed by maintainer choice; required PR reviews and status checks are not configured.

### 3. GitHub Private Vulnerability Reporting

- [x] Enable Private Vulnerability Reporting on GitHub (enabled 2026-12-09)
- [x] Enable Dependabot vulnerability alerts and security updates (enabled 2026-12-09)
- [x] Enable secret scanning and push protection; no existing alerts were found (enabled 2026-12-09)
- [x] Configure `SECURITY.md` with reporting email
- [ ] Add code owners (`.github/CODEOWNERS`) if applicable
- [x] Configure Dependabot npm update schedules for the palette and Docker runtime, plus GitHub Actions (`.github/dependabot.yml`, 2026-12-09)

### 4. npm Trusted Publishing (OIDC) Setup

This is **required** for the stable GitHub Actions workflow to publish without
storing npm tokens. Configure it only after the bootstrap placeholder exists on
npm; the package settings page is unavailable before the first publish.

#### On npmjs.com:

1. Go to `https://www.npmjs.com/settings/@redkern/packages`
2. Find `@redkern/node-red-snowflake` package
3. Click on the package name, then **Settings**
4. Scroll to "Trusted Publishers"
5. Click **"Add a publisher"** and select **GitHub Actions**
6. Enter:
   - Organization: `redkern`
   - Repository: `node-red-snowflake`
   - Workflow filename: `publish.yml`
   - Environment: leave empty (the stable `publish.yml` job does not target a GitHub environment)
7. Click **Add trusted publisher**

#### Equivalent CLI (npm 11.15.0+):

```bash
npm trust github @redkern/node-red-snowflake \
  --file publish.yml \
  --repo redkern/node-red-snowflake \
  --allow-publish
```

### 5. npm Security Settings

After trusted publisher is configured:

1. Go to `https://www.npmjs.com/settings/@redkern/packages`
2. Click the package, then **Settings**
3. Under **Publishing permissions**, select:
   - **Require two-factor authentication** ✓
   - **Disallow tokens** ✓

This ensures **only** the GitHub Actions workflow (via OIDC) can publish; manual publishing is blocked.

### 6. GitHub Repository Variables

In GitHub Settings > Secrets and variables > Actions > **Variables**:

```
ENABLE_NPM_PUBLISH = true          (set only when releasing)
SNOWFLAKE_RELEASE_GATES_PASSED = true (set after all gates pass)
SNOWFLAKE_INTEGRATION_ENABLED = true  (set after integration secrets configured)
```

**Important:** Keep `ENABLE_NPM_PUBLISH = false` by default. Set it to `true` only moments before release, then back to `false` after. This prevents accidental publishes.

### 7. GitHub Repository Secrets (Integration Only)

If running live Snowflake integration tests, add in Settings > Secrets and variables > Actions > **Secrets**:

```
SNOWFLAKE_TEST_ACCOUNT
SNOWFLAKE_TEST_USER
SNOWFLAKE_TEST_PRIVATE_KEY
SNOWFLAKE_TEST_PRIVATE_KEY_PASSPHRASE (optional)
SNOWFLAKE_TEST_WAREHOUSE
SNOWFLAKE_TEST_DATABASE
SNOWFLAKE_TEST_SCHEMA
SNOWFLAKE_TEST_ROLE
SNOWFLAKE_TEST_PIPE (optional)
SNOWFLAKE_TEST_ACCOUNT_ALT (optional)
```

See [docs/integration-setup.md](./integration-setup.md) for detailed instructions.

---

## For Each Release

### 1. All Release Gates Pass

Verify every item in [release-checklist.md](./release-checklist.md) is checked:

```bash
npm run check:release  # Must exit with code 0
```

For integration tests:

```bash
npm run test:integration  # If SNOWFLAKE_INTEGRATION_ENABLED
```

For spike tests:

```bash
npm run test:spike  # Only if .env.spike configured locally
```

### 2. Update Version & Changelog

```bash
# 1. Update package.json version
# Example: 1.0.0-alpha.2 → 1.0.0-rc.1 → 1.0.0

# 2. Update CHANGELOG.md with entries for this release
# Format: ## X.Y.Z under latest date

# 3. Update package-lock.json
npm install --package-lock-only

# 4. Commit
git add package.json package-lock.json CHANGELOG.md
git commit -m "chore: bump to X.Y.Z"

# 5. Push and wait for CI to pass on main
git push origin main
```

### 3. Create GitHub Release

```bash
# 1. Wait for CI to pass on main
# 2. Go to GitHub > Releases > Draft a new release
# 3. Tag: v1.0.0 (must match package.json)
# 4. Release title: 1.0.0 (or with marketing summary)
# 5. Description: Copy relevant sections from CHANGELOG.md
# 6. If prerelease (alpha/beta/rc), check "Set as a pre-release"
# 7. Click "Publish release"

# CLI alternative (requires gh CLI):
gh release create v1.0.0 \
  --title "1.0.0" \
  --notes "$(sed -n '/^## 1.0.0$/,/^## /p' CHANGELOG.md | head -n -1)"
```

### 4. Publish Workflow Runs

The GitHub Actions `publish.yml` workflow will:

1. Wait for the release to be published
2. Checkout the tag
3. Run `npm run check:release` again
4. Verify the release tag matches `package.json` version
5. Publish to npm with:
   - `--provenance` flag (creates a provenance attestation)
   - `--access public` (makes the package public)
   - `--tag next` (for prerelease versions with `-alpha/-beta/-rc`)
   - `--tag latest` (for stable versions)

### 5. Verify Publication

```bash
# 1. Check npm registry (wait ~30 seconds for CDN)
npm view @redkern/node-red-snowflake@X.Y.Z

# 2. Verify provenance badge appears on npmjs.com
# Go to https://www.npmjs.com/package/@redkern/node-red-snowflake

# 3. Test install in clean environment
mkdir test-install && cd test-install
npm init -y
npm install @redkern/node-red-snowflake@X.Y.Z

# 4. Verify tarball contents
npm pack @redkern/node-red-snowflake@X.Y.Z --dry-run

# 5. Test in clean Node-RED 4.1 and 5.0:
# See publishing.md for detailed instructions
```

### 6. Post-Release

- [ ] Merge any hotfixes into `main`
- [ ] Update GitHub milestone (if using milestones)
- [ ] Announce release (optional): Discord, GitHub Discussions, website, etc.
- [ ] Keep `ENABLE_NPM_PUBLISH = false` in repository variables
- [ ] Review any new issues or PRs

---

## Troubleshooting

### "Trusted publisher not configured"

**Problem:** Publish workflow fails with OIDC error.

**Solution:**
1. Verify setup in [npm Trusted Publishing (OIDC) Setup](#4-npm-trusted-publishing-oidc-setup) above
2. Wait 10 minutes for npm settings to propagate
3. Verify the package exists on npm (the first version must be published manually)
4. Try publishing a prerelease first (e.g., `1.0.0-rc.1`), which is lower risk

### "Package already published"

**Problem:** Workflow fails because version already exists.

**Solution:**
1. npm does not allow republishing the same version
2. Increment version and try again
3. If needed, check npm registry: `npm view @redkern/node-red-snowflake versions`

### "2FA required for publish"

**Problem:** Manual publish still asks for 2FA.

**Solution:**
1. Trusted publishing is working (use GitHub releases instead)
2. If manually publishing is unavailable, use GitHub Actions
3. Never bypass 2FA security settings

### "Release draft has no provenance"

**Problem:** Provenance badge missing on npmjs.com.

**Solution:**
1. Ensure workflow uses `npm publish --provenance`
2. npm CLI must be 11.5.1 or newer (workflow sets this)
3. Wait 10 minutes for npm CDN to update
4. If still missing, delete the version via npm (contact support) and republish

### "Workflow skipped: ENABLE_NPM_PUBLISH not set"

**Problem:** No publish despite creating a release.

**Solution:**
1. Set `ENABLE_NPM_PUBLISH = true` in GitHub repository variables
2. Set `SNOWFLAKE_RELEASE_GATES_PASSED = true` if gates are complete
3. Wait a few seconds for settings to propagate
4. Re-create the release or trigger workflow manually (if available)

---

## One-Time Bootstrap

The package must exist on npm before its Trusted Publisher can be configured.
The guarded GitHub Actions workflow publishes only a temporary `0.0.1-bootstrap`
placeholder; it does not publish the palette or change its version. npm may
also initialize the `latest` tag on first publish, so run the guarded cleanup
workflow to remove that pointer before continuing.

1. Review the workflow and confirm the npm `NPM_BOOTSTRAP_TOKEN` secret is present (inspect its name only, never its value).
2. Run `.github/workflows/npm-bootstrap.yml` with confirmation `PUBLISH_BOOTSTRAP`.
3. Run `.github/workflows/npm-bootstrap-cleanup.yml` with confirmation `REMOVE_BOOTSTRAP_LATEST`.
4. Verify `0.0.1-bootstrap` remains under `next` and `latest` is unset.
5. Configure npm Trusted Publisher for `redkern/node-red-snowflake`, workflow `publish.yml`, with no GitHub environment.
6. Delete the `NPM_BOOTSTRAP_TOKEN` GitHub environment secret and revoke its npm token.
7. Publish the approved stable version only after release gates pass; verify npm provenance confirms the OIDC publisher.

---

## References

- [npm Trusted Publishing](https://docs.npmjs.com/using-npm/publishing-packages-and-modules.html#trusted-publishing)
- [GitHub Actions OIDC Token documentation](https://docs.github.com/en/actions/deployment/security-hardening-your-deployments/about-security-hardening-with-openid-connect)
- [Node-RED Publish Guide](https://github.com/node-red/node-red/wiki/Publishing-Node-RED-modules)
- [Package Publishing Best Practices](https://snyk.io/blog/npm-package-security-best-practices/)

For detailed instructions on first publish and integration testing, see:
- [docs/publishing.md](./publishing.md)
- [docs/integration-setup.md](./integration-setup.md)
