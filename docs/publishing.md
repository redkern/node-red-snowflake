# Publishing

Releases are published from GitHub Actions (`.github/workflows/publish.yml`) with npm trusted publishing (OIDC) and provenance. No npm token is stored in the repository.

## One-time setup

1. **First publish is manual.** npm only lets you configure a trusted publisher for a package that already exists. From a clean checkout, with 2FA enabled on the npm account that owns the `@redkern` scope:

   ```sh
   npm login
   npm run check:release
   npm publish --access public --tag next   # current prerelease, e.g. 1.0.0-alpha.2
   ```

   The `next` dist-tag keeps the prerelease from becoming `latest`.
2. **Trusted publisher.** On npmjs.com open the package settings, section "Trusted Publisher", choose GitHub Actions and enter: organization `redkern`, repository `node-red-snowflake`, workflow filename `publish.yml`, environment empty (or a protected environment if you add one). Equivalent CLI (npm 11.15+): `npm trust github @redkern/node-red-snowflake --file publish.yml --repo redkern/node-red-snowflake --allow-publish`.
3. **Lock down tokens.** In the package settings choose "Require two-factor authentication and disallow tokens", so only the trusted workflow can publish.
4. **Repository settings.** GitHub Private Vulnerability Reporting, Dependabot alerts/updates, secret scanning and push protection are enabled. `main` currently blocks force-push and deletion while allowing direct maintainer pushes; required PR reviews and CI checks are intentionally not configured.

## Each release

1. All gates in [release-checklist.md](release-checklist.md) are ticked with evidence.
2. Bump `version` in `package.json` and `CHANGELOG.md`, run `npm install --package-lock-only`, commit.
3. Set repository variables `ENABLE_NPM_PUBLISH=true` and `SNOWFLAKE_RELEASE_GATES_PASSED=true` (the workflow refuses to publish otherwise).
4. Create a GitHub release with tag `v<version>` matching `package.json`. The workflow upgrades npm to 11.5.1+ (required for OIDC), runs `check:release`, and publishes. Versions with a prerelease suffix (`-alpha`, `-beta`, `-rc`) go to the `next` dist-tag; plain versions go to `latest`.
5. Verify on npmjs.com that the version shows a provenance badge, then install the published tarball in clean Node-RED 4.1 and 5 user directories and check that all three node types load.
