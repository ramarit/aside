# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-06

Initial public release.

### Added

- `withaside init`, `sync`, `diff`, and `check` commands.
- Prisma, Drizzle, raw Postgres/Supabase, Sanity, Contentful, and dbt parsers.
- Canonical schema IR, `SCHEMA.md` renderer, and deterministic PR comments.
- Code, GROQ, GraphQL, git ownership, PII, and dbt lineage enrichment.
- Read-only Snowflake metadata connector.
- Optional BYOK LLM descriptions across Gemini, Anthropic, OpenAI, OpenRouter, OpenCode, Qwen, Kimi, Grok, and local providers, with a content-hash cache.
- Cross-repo impact traversal and MCP helper functions.
- Composite GitHub Action with idempotent PR comments and optional guardrails.
- Path containment and symlink hardening for repository-scoped reads and writes.
- Packaged-CLI smoke tests, coverage thresholds, and action script tests.

### Known limitations

- Single-repository analysis only; the hosted cross-repo graph is not part of this package.
- No MySQL, SQLite, MongoDB, Rails, Django, Python, Go, or Java AST support.
- The GitHub Action uses the published npm package; pin the `version` input for reproducible installs.
- Comments on fork pull requests require a write-capable token and `comment-on-forks: true`.

[0.1.0]: https://github.com/ramarit/aside/releases/tag/v0.1.0
