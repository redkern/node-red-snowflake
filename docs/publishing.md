# Publishing

Releases are published from GitHub Actions (`.github/workflows/release.yml`) with npm trusted publishing (OIDC) and provenance. The publish step explicitly unsets `NODE_AUTH_TOKEN` to prevent token fallback; the bootstrap token is not used for stable publishing.

## First publish and trusted publishing setup

1. **Bootstrap the package name.** npm only lets you configure a trusted publisher for a package that already exists. The GitHub `npm` environment contains the one-time `NPM_BOOTSTRAP_TOKEN`; run the guarded [`npm-bootstrap.yml`](../.github/workflows/npm-bootstrap.yml) workflow and enter `PUBLISH_BOOTSTRAP`. It publishes only a temporary `0.0.1-bootstrap` placeholder, not the palette implementation or stable release. npm may initialize `latest` to the first published version even when `--tag next` is supplied. The stable `1.0.0` publish will replace `latest`; the `next` tag must be updated separately after release.

2. **Configure Trusted Publisher.** On npmjs.com open the package settings, section "Trusted Publisher", choose GitHub Actions and enter: organization `redkern`, repository `node-red-snowflake`, workflow filename `release.yml`, environment `npm`. The publish job uses the GitHub `npm` environment to match this identity. `package.json` must also use the exact GitHub repository URL `git+https://github.com/redkern/node-red-snowflake.git`. Allow direct `npm publish`; enable `npm dist-tag` too if using the `set-next` operation. Equivalent CLI for direct publishing (npm 11.15+): `npm trust github @redkern/node-red-snowflake --file release.yml --repo redkern/node-red-snowflake --environment npm --allow-publish`.
3. **Prove OIDC on the stable release.** After the release gates pass and the version is approved, publish `1.0.0` through the existing release workflow. If a release job must be retried after a workflow fix, dispatch `release.yml` from `main` with operation `publish` and the exact `v<version>` tag; the workflow checks out that tag and verifies it matches `package.json`. Verify the npm provenance points to this repository, workflow, tag, and commit. This stable OIDC publish—not the bootstrap placeholder—proves trusted publishing works.
4. **Update the next tag.** After a stable release, dispatch `release.yml` from `main` with operation `set-next` and the same release tag. The workflow uses OIDC to point the `next` dist-tag at that stable version, replacing any bootstrap placeholder.
5. **Remove the bootstrap credential.** After the OIDC publish succeeds, delete `NPM_BOOTSTRAP_TOKEN` from the GitHub `npm` environment and revoke the npm token. Do not expose or store it anywhere else.
6. **Lock down publishing.** In npm package settings require two-factor authentication and disallow tokens after bootstrap, leaving the trusted publisher as the release path.
7. **Repository settings.** GitHub Private Vulnerability Reporting, Dependabot alerts/updates, secret scanning and push protection are enabled. `main` currently blocks force-push and deletion while allowing direct maintainer pushes; required PR reviews and CI checks are intentionally not configured.

## Each release

1. All gates in [release-checklist.md](release-checklist.md) are ticked with evidence.
2. After all release gates pass, bump `version` in `package.json` and lockfiles, update `CHANGELOG.md`, and run the release checks.
3. Set repository variables `ENABLE_NPM_PUBLISH=true` and `SNOWFLAKE_RELEASE_GATES_PASSED=true` (the workflow refuses to publish otherwise).
4. Create a GitHub release with tag `v<version>` matching `package.json`. The workflow upgrades npm to 11.5.1+ (required for OIDC), runs `check:release`, and publishes. Versions with a prerelease suffix (`-alpha`, `-beta`, `-rc`) go to the `next` dist-tag; plain versions go to `latest`.
5. Verify on npmjs.com that the version shows a provenance badge, then install the published tarball in clean Node-RED 4.1 and 5 user directories and check that all three node types load.
