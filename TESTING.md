# Testing

Aside is tested in layers, from deterministic unit tests to packaged-CLI smoke tests and optional real-world benchmarks.

## Commands

```bash
pnpm typecheck     # strict TypeScript
pnpm test          # Vitest suite
pnpm coverage      # Vitest with enforced coverage thresholds
pnpm build         # tsup CLI + library bundles
pnpm lint:package  # publint package exports/files check (after build)
pnpm qa            # typecheck + coverage + build + package/action smoke tests
pnpm bench         # local performance benchmark (build first)
```

The `pnpm bench` command accepts extra repository paths:

```bash
pnpm build
node scripts/bench.mjs ../my-dbt-repo ../my-prisma-app
```

## Test projects (fixtures)

All fixtures are tiny, self-contained repos checked into `test/fixtures/`. They need no installs, credentials, network, or external services.

| Fixture | Covers |
| --- | --- |
| `prisma-app` | Prisma models, enums, `@map`, `@@map`, relations, indexes, PII |
| `prisma-folder-app` | Prisma schema folder with sibling `.prisma` files |
| `drizzle-app` | Drizzle columns, enums, references, index callbacks, code refs |
| `drizzle-relations-app` | Drizzle `relations()` helper foreign keys |
| `supabase-app` | Raw Postgres / Supabase DDL, comments, indexes |
| `sql-alter-app` | SQL state-machine operations and unsupported-statement recovery |
| `sanity-app` | Sanity documents, fields, validation, lists, references, GROQ refs |
| `contentful-app` | Contentful JSON export, links, arrays, validation enums, GraphQL refs |
| `contentful-migration-app` | `contentful-migration` scripts |
| `multi-source-app` | Drizzle + Sanity + Contentful, DB primary-source selection |
| `dbt-app` | dbt sources, models, tests, lineage, PII propagation, exposures |
| `app-dbt` scenario | App DB + dbt in one repo, exercised in `test/dbt.test.ts` |

Equivalent Prisma, Drizzle, and Supabase fixtures are compared against the same normalized `SchemaIR` so parser drift is caught immediately.

## What the suite covers

- `test/parsers.test.ts` — all parsers, Prisma folder mode, SQL alters, IR equivalence, PII
- `test/diff.test.ts` — breaking/warning/info rules, renames, nullability, enums, code refs, PR comment
- `test/pii.test.ts` — category rules and false-positive exclusions
- `test/code-refs.test.ts` — application, GROQ, GraphQL, gitignore, migration skipping, caps
- `test/git-owner.test.ts` — owner inference, GitHub noreply handling, non-git fallback
- `test/llm.test.ts` — provider selection, cache hits, `--no-llm`, cache invalidation, zero-call reruns
- `test/llm-providers.test.ts` — OpenRouter, OpenCode, Qwen, Kimi, Grok, Ollama, LM Studio, vLLM, and generic OpenAI-compatible routing
- `test/contentful-live.test.ts` — mocked live Space API, drift against committed snapshot, opt-in logic
- `test/dbt.test.ts` — lineage, PII propagation, downstream impact, manifest, `schema.yml` write-back, app+dbt linking
- `test/snowflake.test.ts` — metadata-only query generation, usage/zombie ranking, drift, SDK adapter
- `test/mcp.test.ts` — entity context, downstream impact, PII inventory, source-of-truth ranking
- `test/security.test.ts` — path traversal, symlink escape, HTML/Markdown injection, prototype pollution
- `test/sync-diff.test.ts` — CLI pipeline, idempotence, init, git worktree diff, config preservation
- `test/git-refs.test.ts` — detached HEAD, shallow clone, missing refs, and option-injection safety
- `test/cli.test.ts` — `check` exit codes for clean, breaking, and PII diffs; invalid diff formats
- `test/action-scripts.test.ts` — GitHub Action metadata outputs and guardrail exit codes
- `scripts/package-smoke.mjs` — packed tarball install and CLI init
- `scripts/action-smoke.mjs` — clean/breaking/PII diff plus action script behavior

## Isolation rules

- Tests that write files copy a fixture to a fresh temp directory first. Committed fixtures stay pristine.
- Git integration tests create throwaway repos and commits in temp directories.
- Contentful live tests use an injected fake `fetch`.
- Snowflake tests use an injected query runner and assert every query targets `INFORMATION_SCHEMA` or `SNOWFLAKE.ACCOUNT_USAGE`.
- No test requires a production database, warehouse, CMS token, or LLM key.
- Temp directories are removed after each test.

## CI

`.github/workflows/ci.yml` runs on every push and PR:

1. `pnpm install --frozen-lockfile`
2. `pnpm typecheck`
3. `pnpm test:coverage` on Node 22; `pnpm test` on Node 24
4. `pnpm build`
5. `node scripts/package-smoke.mjs`
6. `node scripts/action-smoke.mjs`
7. A macOS smoke job runs the same suite without coverage on Node 22.

The package smoke test packs the CLI, installs the tarball into a temp project,
runs `withaside init`, and verifies generated tables. The action smoke test
runs a real git diff through the built CLI, then exercises the action metadata
and guardrail scripts for clean, breaking, and PII changes.

## Third-party runners

The workflow uses:

```yaml
runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}
```

Set the repository variable `CI_RUNNER` after installing a runner provider (Blacksmith, Depot, RunsOn, BuildJet, Namespace, etc.). The composite GitHub Action also runs on any Linux or macOS runner selected by the caller.

## Real-world validation

Real OSS repositories are intentionally not vendored. Use the benchmark script for manual validation, for example:

```bash
node scripts/bench.mjs /path/to/jaffle_shop /path/to/dub
```

Recent smoke results:

- `dub` Prisma folder schema: 40 entities, ~1.1s sync, ~173 MB peak RSS
- `jaffle_shop` dbt: 5 entities, ~80ms sync, ~139 MB peak RSS

## Known gaps

- Coverage thresholds are intentionally modest while the parser surface expands: 70% statements, 74% lines, 55% branches, 80% functions. Raise them as coverage improves.
- No browser/UI tests; this is a CLI/library.
- The composite action is exercised by `.github/workflows/action-selftest.yml` against a packed local CLI and a real fixture repository. A same-repository PR run also verified one idempotent comment and an update-in-place rerun; fork PR behavior still needs a sandbox with a write-capable token.
- External provider APIs are contract-tested with fakes; live API tests are opt-in because they need credentials.
- Fuzzing, mutation testing, and a Windows CI job are not set up yet.
