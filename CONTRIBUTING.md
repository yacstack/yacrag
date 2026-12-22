# Contributing to yacRag

Thank you for helping. Bug reports, ideas and pull requests are welcome.

## Contributor License Agreement

The core of yacRag is offered under the [GNU AGPL v3.0](LICENSE), the folder [ee/](ee/) under the [yacRag Enterprise License](ee/LICENSE), and both under commercial licenses ([LICENSING.md](LICENSING.md), [LICENSE-COMMERCIAL.md](LICENSE-COMMERCIAL.md)). To keep that possible, every contribution falls under the [Contributor License Agreement](CLA.md). You keep the copyright in your work.

There is nothing to sign. By opening a pull request you accept the CLA; the pull request template asks you to tick a box to confirm it. If you contribute for your employer, make sure you may accept it on its behalf.

## Pull requests

- One topic per pull request.
- Run `pnpm check` (format, lint, typecheck, tests) before you push. Set up the development environment as described in the [README](README.md#development).
- Add or update tests for changed behaviour.
- Add an entry to [CHANGELOG.md](CHANGELOG.md) under `[Unreleased]`.
- Code, identifiers and documentation are in English. The changelog is in German.
- Code from other projects: name its origin and license in the pull request. Only licenses compatible with the AGPL v3.0 and with commercial licensing are accepted (for example MIT, BSD, Apache-2.0).

## Sensitive data

This repository is public. `pnpm install` turns on the git hooks in `.githooks/`: before every commit they block secrets, personal data (email addresses, IBANs, card numbers), confidential terms and files such as `.env`. Run `pnpm scan:sensitive` to check all files. If a line is a false positive for a secret or personal-data rule, add `sensitive-scan: allow` to it. Use neutral examples (`example.com`) in code, tests and docs.

## Security issues

Do not open a public issue. Report security problems to efec AG directly: https://efec.de
