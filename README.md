# Aside

[![CI](https://github.com/ramarit/aside/actions/workflows/ci.yml/badge.svg)](https://github.com/ramarit/aside/actions/workflows/ci.yml)
[![CodeQL](https://github.com/ramarit/aside/actions/workflows/codeql.yml/badge.svg)](https://github.com/ramarit/aside/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Your database, CMS, and warehouse schemas — explained, guarded, and kept fresh.**

Aside is a Git-native metadata and schema guardrail tool for engineering teams and their AI coding agents. It reads your repository, not production rows: Postgres, Supabase, Prisma, Drizzle, Sanity, Contentful, dbt, and a read-only Snowflake metadata connector.

```bash
npx withaside init
```

That command detects every supported source in the repo, writes `aside.config.json`, and generates:

- `SCHEMA.md` — compact, human- and AI-readable schema documentation
- `.aside/schema.json` — a canonical schema IR for agents and tooling

Run it again whenever a schema, CMS model, or dbt model changes:

```bash
npx withaside sync
```

## Why Aside

- **Deterministic first, LLM second.** Parsing, diffing, code references, dbt lineage, git ownership, and baseline PII detection work offline with `--no-llm`. An LLM is optional and only synthesizes short descriptions or ambiguous PII classifications, cached by content hash.
- **No production data access.** The default mode reads Git only. The Snowflake connector uses a read-only metadata role and only queries `INFORMATION_SCHEMA` and `SNOWFLAKE.ACCOUNT_USAGE`.
- **Multi-source repositories.** A Next.js app with Drizzle + Sanity + dbt becomes one unified schema IR with `sources: ["drizzle", "sanity", "dbt"]`.
- **No PR noise.** The GitHub Action is silent unless a PR changes a schema, migration, CMS model, or dbt model. When it comments, it updates one idempotent comment.
- **Files in Git, not a walled garden.** `SCHEMA.md` and `.aside/schema.json` live in the repository so reviewers, Cursor, Claude Code, and other agents can read them immediately.

## Supported sources

| Source | What Aside reads |
| --- | --- |
| Prisma | `schema.prisma` (`@map`, `@@map`, enums, relations, indexes) |
| Drizzle (Postgres) | `pgTable`, `pgEnum`, `relations()`, column chains, references, table indexes |
| Raw Postgres / Supabase | SQL migrations using `CREATE`, `ALTER`, `DROP`, comments, enums, indexes |
| Sanity | `sanity.config.*`, `sanity/schemaTypes/**/*.{ts,js}`, `defineType` / `defineField`, validation, options.list, references |
| Contentful | content-type JSON exports, `contentful/migrations/**/*`, optional live Space API drift |
| dbt | `dbt_project.yml`, `sources.yml`, `schema.yml`, `models/**/*.sql`, `manifest.json` |
| Snowflake | Read-only metadata connector for tables, columns, usage, and zombie tables |

Autodetection picks one primary database representation (Prisma > Drizzle > SQL migrations) and adds every CMS/warehouse source it finds. That avoids double-counting a Prisma schema and its SQL migrations as two databases.

## Commands

| Command | What it does |
| --- | --- |
| `withaside init` | Detects sources, writes `aside.config.json`, and runs the first sync. |
| `withaside sync` | Re-parses the checkout, enriches metadata, and updates `SCHEMA.md` + `.aside/schema.json`. |
| `withaside diff` | Compares a base git ref with the working tree or another ref. |
| `withaside check` | Runs a diff and exits `1` when a configured guardrail triggers. |

### `sync`

```bash
npx withaside sync
npx withaside sync --no-llm
npx withaside sync --config config/aside.json
npx withaside sync --contentful-live
npx withaside sync --dbt-descriptions
```

Without an LLM API key, sync stays fully deterministic and makes zero network calls. LLM results are cached in `.aside/cache.json` (gitignored).

### LLM providers

| Provider | Env key | Default model |
| --- | --- | --- |
| Google Gemini | `GEMINI_API_KEY` | `gemini-2.5-flash` |
| Anthropic | `ANTHROPIC_API_KEY` | `claude-haiku-4-5` |
| OpenAI | `OPENAI_API_KEY` | `gpt-4o-mini` |
| OpenRouter | `OPENROUTER_API_KEY` | `openrouter/auto` |
| OpenCode Console | `OPENCODE_API_KEY` | `deepseek-v4.1-flash-free` |
| Qwen / DashScope | `DASHSCOPE_API_KEY` or `QWEN_API_KEY` | `qwen-plus` |
| Kimi / Moonshot | `MOONSHOT_API_KEY` or `KIMI_API_KEY` | `kimi-k3.1-pro` |
| xAI Grok | `XAI_API_KEY` or `GROK_API_KEY` | `grok-4.7` |
| Ollama (local) | none | `llama3.2` |
| LM Studio (local) | none | `local-model` |
| vLLM (local) | none | `local-model` |
| Any OpenAI-compatible server | optional | set via config/env |

Auto-selection order is Gemini → Anthropic → OpenAI → OpenCode → Qwen → Kimi → Grok → OpenRouter. Local providers are **never auto-selected**; set `llm.provider` explicitly.

```json
{
  "llm": {
    "enabled": true,
    "provider": "ollama",
    "model": "qwen2.5-coder:7b"
  }
}
```

```json
{
  "llm": {
    "enabled": true,
    "provider": "openai-compatible",
    "model": "llama-local"
  }
}
```

Local/generic endpoints:

| Runtime | Default base URL | Env override |
| --- | --- | --- |
| Ollama | `http://127.0.0.1:11434/v1` | `OLLAMA_BASE_URL`, `OLLAMA_HOST`, `OLLAMA_MODEL` |
| LM Studio | `http://127.0.0.1:1234/v1` | `LMSTUDIO_BASE_URL`, `LMSTUDIO_MODEL` |
| vLLM | `http://127.0.0.1:8000/v1` | `VLLM_BASE_URL`, `VLLM_MODEL` |
| Generic | none | `OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_COMPATIBLE_MODEL`, `OPENAI_COMPATIBLE_API_KEY` |

`ASIDE_LLM_PROVIDER` can force a provider in auto mode. Provider-specific base/model env overrides are available for every cloud provider (for example `OPENROUTER_MODEL`, `OPENROUTER_BASE_URL`, `DASHSCOPE_BASE_URL`, `MOONSHOT_MODEL`, `XAI_MODEL`).

`--contentful-live` (or `CONTENTFUL_LIVE=true`) reads the live Contentful content model from the Space API instead of Git exports. It requires a read-only `CONTENTFUL_SPACE_ID` plus `CONTENTFUL_MANAGEMENT_TOKEN` or `CONTENTFUL_DELIVERY_TOKEN`.

### `diff`

```bash
npx withaside diff --base origin/main
npx withaside diff --base origin/main --format json
npx withaside diff --base origin/main --format pr-comment --output comment.md
```

Diff formats: `md`, `json`, and `pr-comment`. Use `--json-output <path>` to write machine-readable JSON alongside the selected format.

Breaking changes include matching code references. For dbt, they also include **Downstream Warehouse Impact** — every downstream model, mart, and exposure reachable through `ref()` lineage.

### `check`

```bash
npx withaside check \
  --base origin/main \
  --fail-on-breaking \
  --fail-on-unclassified-pii
```

Contentful live drift:

```bash
npx withaside check \
  --contentful-live \
  --fail-on-contentful-drift
```

`check` compares the live Contentful model against the committed `.aside/schema.json` and reports out-of-band editor changes.

## dbt

Aside parses dbt entirely from Git:

- `dbt_project.yml` model paths and project schema
- `sources.yml` source tables and column tests
- `schema.yml` descriptions, `not_null`, `unique`, `accepted_values`
- `models/**/*.sql` `source()` / `ref()` DAG and SELECT projections
- `target/manifest.json` when present

It generates column-level lineage and propagates PII through `ref()` chains. `--dbt-descriptions` fills missing model/column descriptions back into `schema.yml` without overwriting existing prose. Masked or hashed outputs (`sha256`, `md5`, `mask_`, `email_hash`, etc.) stop propagation. When a staging model drops or renames a column, the PR comment lists downstream marts and exposures.

```markdown
### Downstream Warehouse Impact (2)

- `analytics.dim_organizations.plan_tier` (models/marts/dim_organizations.sql:5) — via `analytics.stg_organizations.plan_tier`
- `exposure.mrr_dashboard` — via `analytics.fct_mrr`
```

## Cross-repo lineage (hosted)

The open-source library exposes the impact traversal used by Aside Cloud:

```ts
import { computeCrossRepoImpact } from "withaside";

const impacts = computeCrossRepoImpact(
  "public.organizations",
  dbtSchemaIR,
  "plan_tier",
  [{ from: "public.organizations", to: "raw_app.public.organizations" }],
);
```

The hosted Org Entity Graph, snapshot ingestion, automatic app-PR enrichment across repositories, and hosted MCP server are commercial v2.5 capabilities.

The pure MCP tool helpers are also exported for local agents and tests: `getEntityContext`, `getDownstreamImpactForEntity`, `findSourceOfTruth`, and `listPiiColumns`.

## Snowflake read-only metadata connector

The connector never queries customer rows. It only runs metadata queries against `INFORMATION_SCHEMA` and `SNOWFLAKE.ACCOUNT_USAGE`.

```ts
import {
  createSnowflakeSdkRunner,
  diffSnowflakeAgainstSnapshot,
  fetchSnowflakeMetadata,
} from "withaside";

const query = createSnowflakeSdkRunner(connection);
const live = await fetchSnowflakeMetadata({ database: "ANALYTICS", query });
const drift = diffSnowflakeAgainstSnapshot(committedSnapshot, live);
```

Usage fields include 30-day query counts, distinct users, last queried time, zombie status (0 queries in 90 days), and popularity rank.

Recommended role:

```sql
CREATE ROLE ASIDE_METADATA_READER;
GRANT IMPORTED PRIVILEGES ON DATABASE SNOWFLAKE TO ROLE ASIDE_METADATA_READER;
GRANT USAGE ON DATABASE ANALYTICS TO ROLE ASIDE_METADATA_READER;
-- No SELECT on base tables.
```

## Configuration

```json
{
  "$schema": "https://raw.githubusercontent.com/ramarit/aside/main/schema/config.v1.json",
  "source": "auto",
  "paths": {
    "prisma": "prisma/schema.prisma",
    "drizzle": "src/db/schema.ts",
    "migrations": "supabase/migrations",
    "sanity": "sanity/schemaTypes",
    "contentful": "contentful/schema.json",
    "dbt": "dbt_project.yml"
  },
  "output": {
    "markdown": "SCHEMA.md",
    "json": ".aside/schema.json"
  },
  "llm": {
    "enabled": true,
    "provider": "auto",
    "model": "auto"
  },
  "overrides": {
    "tables": {
      "users": {
        "owner": "@platform-team",
        "description": "Core authenticated accounts."
      }
    },
    "columns": {
      "users.phone_number": {
        "pii": { "category": "phone", "classified": true }
      }
    }
  }
}
```

Overrides are applied last, so `withaside sync` never overwrites your descriptions, owners, or acknowledged PII classifications.

## What `SCHEMA.md` looks like

```markdown
Sources: Drizzle · Postgres (`src/db/schema.ts`) · Sanity (`sanity/schemaTypes` +4)
Tables: 14 · PII Columns: 5 (2 unclassified)

## users

| Column | Type | Nullable | Flags | Description |
| --- | --- | --- | --- | --- |
| `id` | `uuid` | no | PK |  |
| `organization_id` | `uuid` | no | FK |  |
| `email` | `text` | no | Unique · PII (email, unclassified) |  |
```

The generated file is intentionally compact and deterministic: no timestamps, no volatile ordering, and no noisy prose.

## GitHub Action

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

- Zero schema changes → no comment.
- Schema changes → one comment, updated in place via `<!-- aside-schema-diff -->`.
- Breaking changes include affected app files and downstream dbt models.
- Comments on fork pull requests are skipped by default because GitHub gives `pull_request` runs a read-only token. Set `comment-on-forks: true` only when you provide a token that can write to the base repository.
- Pin the action to a release tag or commit SHA, and pin the `version` input for reproducible installs.

See [`action/README.md`](action/README.md).

## How it works

```text
schema files / migrations / CMS models / dbt models
        │
        ▼
   parsers ─────────────► canonical SchemaIR (.aside/schema.json)
        │                         │
        │                         ├── code, GROQ, and GraphQL references
        │                         ├── git ownership
        │                         ├── deterministic PII + dbt lineage propagation
        │                         ├── optional LLM + hash cache
        │                         └── manual overrides
        ▼
   diff engine ──────────► PR comment / check exit code
        │
        ▼
   SCHEMA.md renderer
```

All parsers emit the same IR. The diff engine, enrichers, and renderers only consume that IR.

## Library usage

```ts
import {
  loadConfig,
  parseSchema,
  enrichCodeReferences,
  classifyIrPii,
  propagateLineagePii,
  diffSchemas,
  computeDownstreamImpact,
  renderSchemaMarkdown,
} from "withaside";
```

## Open-core boundary

**Open source (MIT, free forever):** the single-repo CLI (`init`, `sync`, `diff`, `check`), all parsers (Prisma, Drizzle, SQL migrations, Sanity, Contentful, dbt), code/git/PII/lineage enrichers, `SCHEMA.md` generator, BYOK LLM support, the Snowflake read-only metadata connector, and the basic GitHub Action.

**Commercial / hosted (v2.5+):** zero-config hosted GitHub App, org-wide cross-repo blast radius, snapshot ingestion, hosted MCP server, audit exports, Slack/Linear alerts, and multi-tenant billing.

## Non-goals

No production row access, no hosted dashboard in the OSS package, no MySQL/SQLite/MongoDB, no Rails/Django, no Python/Go/Java AST analysis, and no Stripe billing in this repository.

## Development

```bash
pnpm install
pnpm qa       # typecheck + coverage + build + package/action smoke tests
pnpm bench
```

Requires Node 22+ and pnpm. Fixture repositories under `test/fixtures/` cover Prisma, Drizzle, Supabase, Sanity, Contentful, multi-source, and dbt schemas.

See [`CONTRIBUTING.md`](CONTRIBUTING.md), [`TESTING.md`](TESTING.md), [`SECURITY.md`](SECURITY.md), [`SUPPORT.md`](SUPPORT.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md), [`CHANGELOG.md`](CHANGELOG.md), and [`RELEASE.md`](RELEASE.md).

## License

MIT
