# Contributing to Aside

Thanks for helping make database schemas safer and easier to understand.

## Development setup

```bash
pnpm install
pnpm qa       # typecheck + coverage + build + package/action smoke tests
```

Requires Node 22+ and pnpm.

### Third-party CI runners

The CI workflow uses `runs-on: ${{ vars.CI_RUNNER || 'ubuntu-latest' }}`. After installing a runner provider's GitHub App, set the repository variable `CI_RUNNER` to its runner label (for example `blacksmith-4vcpu-ubuntu-2404`, `depot-ubuntu-24.04-4`, `runs-on=ubuntu-24.04`, or `buildjet-4vcpu-ubuntu-2204`). No workflow changes are needed.

The composite GitHub Action also runs on any Linux or macOS runner; callers choose the runner in their own workflow.

Testing strategy and fixtures are documented in [`TESTING.md`](TESTING.md). Participation is governed by [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

## Project layout

```text
src/
  cli.ts                 CLI entry point (init, sync, diff, check)
  config.ts              aside.config.json loader + Zod validation
  ir/types.ts            canonical SchemaIR
  parsers/               Prisma, Drizzle, SQL, Sanity, Contentful, and dbt parsers
  connectors/            read-only Snowflake metadata connector
  lineage/               downstream impact and cross-repo lineage traversal
  dbt/                   schema.yml description write-back
  enrich/                code/GROQ/GraphQL references, git ownership, PII, overrides
  diff/engine.ts         deterministic base/head diff, severity rules, downstream impact
  llm/                   optional BYOK providers + content-hash cache
  render/                SCHEMA.md and PR comment renderers
  sync.ts                sync pipeline
  diff-repo.ts           git worktree diff pipeline
  init.ts                init/detection pipeline
action/                  composite GitHub Action
test/fixtures/           Prisma, Drizzle, Supabase, and SQL alter fixtures
```

## Ground rules

1. **Deterministic first.** Parsing, diffing, code references, git ownership, and baseline PII detection must work offline. Do not add network calls outside `src/llm/`.
2. **Parsers emit the IR.** Do not leak Prisma, Drizzle, or PostgreSQL AST types into the diff engine or renderers.
3. **No production database credentials.** v1 reads Git files only.
4. **Keep output stable.** Avoid timestamps, random ordering, and unrelated metadata churn in `SCHEMA.md` and generated comments.
5. **No parser crash on unsupported SQL.** Log a debug message and continue with the next statement.
6. **Snowflake stays metadata-only.** The connector must never query customer rows; only `INFORMATION_SCHEMA` and `SNOWFLAKE.ACCOUNT_USAGE`.

## Adding a parser feature

- Add a fixture under `test/fixtures/` that reproduces the real-world shape.
- Extend the relevant parser to emit the canonical `SchemaIR`.
- Add or update a test in `test/parsers.test.ts`.
- If the feature changes cross-parser behavior, verify the equivalent Prisma/Drizzle/Supabase fixtures still produce the same normalized table, column, FK, and index shapes.
- dbt changes should include lineage/PII propagation tests; Snowflake changes should use the fake query runner and assert no row-level SQL is generated.

## Changing diff severities

The severity table in the README/spec is a contract. If you change a rule:

- Update `src/diff/engine.ts`.
- Add a focused test in `test/diff.test.ts` covering both the new severity and the generated PR comment.
- Call out the behavior change in your pull request.

## Commit style

Use clear, imperative commit messages, for example:

```text
add SQL enum rename support
fix false positive on _verified columns
```

## License

By contributing, you agree that your contributions are licensed under the MIT License.
