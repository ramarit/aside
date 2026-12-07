# Aside Schema Guard Action

Runs `withaside diff` on a pull request, posts one idempotent comment, and optionally fails the job on breaking changes or new unclassified PII. If the pull request does not touch the schema, the action does not post a comment.

```yaml
name: Schema guard

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  aside:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - uses: ramarit/aside/action@main
        with:
          version: 0.1.0
          fail-on-breaking: true
          fail-on-unclassified-pii: true
```

For this repository, use `uses: ./action` while testing locally. The published action installs the `withaside` CLI from npm, so the selected `version` must exist on npm. Pin a release tag or commit SHA in production.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `base` | PR base branch | Git ref to compare against. |
| `head` | `HEAD` | Working tree or ref to compare. |
| `config` | auto-detect | Path to `aside.config.json`. |
| `working-directory` | `.` | Repository subdirectory to analyze. |
| `comment` | `true` | Set to `false` to skip PR comments. |
| `comment-on-forks` | `false` | Allow commenting on fork PRs when a write-capable `github-token` is supplied. |
| `fail-on-breaking` | `false` | Fail on breaking schema changes. |
| `fail-on-unclassified-pii` | `false` | Fail on new unclassified PII. |
| `version` | `0.1.0` | Exact `withaside` package version to install. Set `latest` only if you accept non-reproducible installs. |
| `package` | `withaside` | Package name or local tarball path. Advanced use for mirrors and self-tests. |
| `github-token` | `github.token` | Token used to update the comment. |

## Outputs

- `has-changes`
- `breaking-changes`
- `unclassified-pii`

## Notes

- `actions/checkout` should use `fetch-depth: 0` or at least fetch the base branch. The action also attempts a shallow fetch of the PR base branch.
- The comment is updated in place using the `<!-- aside-schema-diff -->` marker.
- If the repo includes dbt, breaking changes include a **Downstream Warehouse Impact** section derived from `ref()` lineage and exposures.
- The action does not call an LLM. Diffing and PII detection are deterministic and offline.
- Add `pull-requests: write` permission; otherwise GitHub will reject the comment step.
- Fork PRs use a read-only `GITHUB_TOKEN`. The comment step is skipped for forks by default; set `comment-on-forks: true` only with a write-capable token.
- `version` defaults to the CLI release tested with this action. Override it only when you have tested the combination.
- `package` is normally left as `withaside`. For a private mirror or CI self-test, pass a local `.tgz` path; the action installs that file instead of fetching from npm.
- The action is compatible with third-party GitHub Actions runners (Blacksmith, Depot, RunsOn, BuildJet, Namespace, etc.). The caller selects the runner in `runs-on`; no action configuration is needed. Use a Linux runner for the fewest surprises.
