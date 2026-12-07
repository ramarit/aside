# Security

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting on this repository (Security → Report a vulnerability). Do not open a public issue for an undisclosed vulnerability.

## Security model

- **Git-first by default.** Aside reads schema, migration, CMS, and dbt files from the repository. It does not connect to an application database.
- **No customer rows.** The Snowflake connector only queries `INFORMATION_SCHEMA` and `SNOWFLAKE.ACCOUNT_USAGE`. Generated SQL is fixed; the only interpolated identifier is a validated database name.
- **Repository-contained paths.** Config schema/output paths, dbt model paths, imports followed by ts-morph, and generated-file writes are constrained to the repository root. Symlinked output directories that escape the root are rejected.
- **Git commands use `execFile`, never a shell.** Git refs use `--end-of-options`.
- **LLM usage is opt-in via provider keys or an explicit local provider.** Prompts contain schema metadata and up to three code snippets; results are cached locally in `.aside/cache.json` (gitignored by `withaside init`). Local providers are never auto-selected.
- **Contentful live mode is opt-in** via `--contentful-live` or `CONTENTFUL_LIVE=true` and requires a read-only token.

## GitHub Action

- Requires `pull-requests: write` to create/update the single Aside comment.
- For pull requests from forks, GitHub gives the workflow a read-only token. The action skips the comment step by default; set `comment-on-forks: true` only with a write-capable token.
- The action defaults to the exact CLI version it was tested with. Override `version` only for a tested upgrade; `latest` is non-reproducible.
- Run the action on a trusted workflow file. Do not execute unreviewed PR code with repository secrets.
- Third-party runners are supported; the caller chooses the runner and must trust that provider.

## Supported versions

Security fixes are provided for the latest `0.x` release. This project is pre-1.0 and the IR/CLI may evolve.

Dependabot security updates, secret scanning, and push protection are enabled on the canonical repository. CodeQL runs on pushes, pull requests, and a weekly schedule.
