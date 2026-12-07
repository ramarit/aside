# Releasing Aside

This is the maintainer runbook for publishing the CLI/library and the bundled
GitHub Action. The canonical repository is
[`ramarit/aside`](https://github.com/ramarit/aside).

## Versioning

- The package follows SemVer. While pre-1.0, minor versions may include breaking
  CLI or IR changes; call them out in the changelog.
- Release tags are `vX.Y.Z` and must match `package.json` `version`.
- npm dist-tags: publish release candidates to `next`, and promote the tested
  release to `latest`.
- The GitHub Action lives in `action/` and is referenced as
  `ramarit/aside/action@vX.Y.Z`. Use an immutable version tag for releases and
  pin a commit SHA in production examples.
- The action's `version` input is the exact CLI version it installs. When the
  CLI version changes, update the action default and cut a new action tag.

## Before the first publish

1. Confirm the public repository is `ramarit/aside` and the default branch is
   `main`.
2. Confirm the npm account that will publish owns the unscoped `withaside`
   name; the first publish claims it. Enable 2FA on that account.
3. Add an `NPM_TOKEN` repository secret for the first publish. After the first
   publish, configure npm trusted publishing for:
   - repository: `ramarit/aside`
   - workflow: `release.yml`
   - environment: leave empty unless a protected environment is added
   Then remove the `NPM_TOKEN` secret so releases use GitHub OIDC provenance.
4. Enable GitHub private vulnerability reporting for `SECURITY.md`.
5. Protect `main`: require the `CI / test (22)` and `CI / test (24)` checks,
   require a pull request, and disallow force pushes. Do not require approvals
   if you are the only maintainer yet.
6. Add `NPM_TOKEN` only as a temporary bootstrap secret. Never commit it.

## Release gate

Run from a clean checkout:

```bash
pnpm install --frozen-lockfile
pnpm qa
pnpm audit --prod
```

`pnpm qa` runs typecheck, coverage-gated tests, the build, publint, a
packed-tarball install, and the action script smoke test. You can also run the
release workflow as a dry run without publishing:

```bash
gh workflow run release.yml -f publish=false
```

Then verify:

- [ ] `npm pack --dry-run` contains `dist`, `action`, `schema`, `README.md`,
      `LICENSE`, `SECURITY.md`, and `CHANGELOG.md`.
- [ ] The packed CLI runs `init`, `sync`, `diff`, and `check` from a clean temp
      directory.
- [ ] `pnpm bench` is within the expected range; add a large real repository if
      parser performance changed.
- [ ] The action scripts pass `test/action-scripts.test.ts`.
- [ ] The `Action self-test` workflow passes. It packs the local CLI, runs the
      composite action on a clean fixture, detects breaking/PII changes, and
      verifies the guardrail exits non-zero.
- [ ] A same-repository PR run posts one Aside comment and a rerun updates it
      in place. Fork PRs need a separate sandbox with a write-capable token.
- [ ] The README quickstart and action examples are copy-paste correct.
- [ ] `CHANGELOG.md` describes the release and any known limitations.
- [ ] `SECURITY.md` and supported-version expectations are current.

## Publish a release candidate

1. Set `package.json` `version` to `X.Y.Z-rc.N`.
2. Commit and push `main`.
3. Run the `Release` workflow manually with `publish: true`. It also uploads the
   packed tarball as a workflow artifact.
4. Verify the npm dist-tag:

```bash
npm view withaside@X.Y.Z-rc.N version dist.tarball
npm dist-tag add withaside@X.Y.Z-rc.N next
```

5. Test the published package in a clean directory:

```bash
mkdir /tmp/aside-rc && cd /tmp/aside-rc
npx withaside@X.Y.Z-rc.N init --yes --no-llm
npx withaside@X.Y.Z-rc.N diff --base HEAD --format json
```

6. Run the action from a sandbox repository with the candidate CLI version.
   Test a no-change PR, a breaking change, new PII, a rerun (comment update),
   a fork PR, and a missing `pull-requests: write` permission.

## Publish the stable release

1. Set `package.json` `version` to `X.Y.Z` and update `CHANGELOG.md`.
2. Update `action/action.yml` `version` default to the same CLI version and
   update `action/README.md` if inputs changed.
3. Commit, push, and wait for CI to pass on both Node 22 and Node 24.
4. Create and push an annotated tag:

```bash
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin vX.Y.Z
```

5. The `Release` workflow publishes with `--provenance --access public`, uploads
   the packed tarball, then creates the GitHub release from generated notes and
   attaches the tarball as a release asset.
6. Verify:

```bash
npm view withaside@X.Y.Z version dist.integrity
npm view withaside dist-tags
```

7. Promote the action reference in the README from `@main` to `@vX.Y.Z`. If you
   later add a moving major tag (`v0`/`v1`), document exactly which immutable
   release it points to.

## Rollback

- Do not move or delete a published npm version. Publish a patch and deprecate
  the bad version with `npm deprecate withaside@X.Y.Z "reason"`.
- Do not move an immutable `vX.Y.Z` action tag. Publish a new patch tag. A
  moving `v0`/`v1` tag can be moved only after the replacement is verified.
- If the action installs the wrong CLI version, bump the action default, cut a
  new action tag, and update the README.

## Dogfooding at work

Use a staged rollout, not a required check on day one:

1. Private sandbox repository. Run the action in advisory mode
   (`fail-on-breaking: false`, `fail-on-unclassified-pii: false`) as a
   non-required job. Pin the action SHA and the CLI version.
2. Public sandbox repository. Exercise a fork PR and confirm the comment step is
   skipped gracefully with the default token.
3. One low-risk work repository. Run advisory for one week and compare comments
   against manual expectations.
4. Enable `fail-on-breaking` first; enable `fail-on-unclassified-pii` after the
   false-positive rate is acceptable.
5. Only then add the action to critical repositories or required checks.

Do not pass LLM, database, Contentful, or Snowflake credentials during the
pilot unless you are specifically testing that optional path. The default action
is Git-only and deterministic.

## Post-release

- Watch issues and the npm download/error reports for one week.
- Publish 0.1.x patches for regressions; batch non-urgent parser fixes.
- Revisit coverage thresholds after adding real-world fixtures.
- Plan an external alpha with 3-5 users before making broad performance or
  correctness claims.
