# Contributing

Start with the [local guide](docs/local-development.md). Small fixes, clearer
exercises and reproducible bug reports are welcome. Discuss architectural or
paid-service changes in an issue before implementation.

## Development

1. Use a supported Node version, then run `npm ci`.
2. Run `npm run check` and `npm run build`.
3. Run `npm run test:integration` for API/database/migration changes.
4. Run `npm run test:browser` for UI changes; see the browser setup in the local guide.
5. Run `npm run test:container` after building `horizondb-ci` for runtime/image changes.
6. Compile changed Bicep; never provision or push images as a PR test.

Full hook tests need PowerShell 7.3+ and Bash. `npm run doctor -- --tests` checks
the toolchain and local interactive prerequisites; missing real Entra IDs do not
prevent fixture-based tests. Do not add a production authentication bypass.

Keep changes focused and update related guides. Add regression tests for changed
behavior, not implementation details. Preserve owner-filtered queries, trusted
TLS and scoped cleanup. Add a new immutable numbered migration instead of
editing an applied file; explain compatibility and recovery implications.

## Pull requests

Describe the problem, change, test evidence and any cost/security/schema impact.
Use synthetic screenshots only. Never include tokens, passwords, personal note
content, internal links or local Azure state. CI runs untrusted PRs without Azure
credentials; do not introduce `pull_request_target` execution of contributor code.

Contributions are provided under the [MIT license](LICENSE). Submit only work
you have the right to share and preserve third-party notices. This community
sample is not an official product support channel or production certification.
