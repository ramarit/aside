# Support

Aside is pre-1.0 and maintained on a best-effort basis. There is no commercial
support SLA for the open-source package.

## Where to ask

- **Bug reports:** open an issue with the bug report template.
- **Feature requests:** open an issue with the feature request template.
- **Security vulnerabilities:** use GitHub private vulnerability reporting, as
  described in [`SECURITY.md`](SECURITY.md). Do not open a public issue.
- **Usage questions:** include the command, `aside.config.json` (redacted), Node
  version, schema source, and relevant `--debug` output.

## Before opening an issue

1. Run `pnpm qa` or the equivalent command in your environment.
2. Check the [known limitations](README.md#non-goals) and
   [`TESTING.md`](TESTING.md#known-gaps).
3. Remove secrets, tokens, customer data, and private schema names.
