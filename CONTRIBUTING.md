# Contributing to kedo

Thank you for helping. Bug reports, ideas and pull requests are all welcome.

## Issues

Say what you did, what you expected and what happened, with kedo's version (Settings) and your system. A small `.kedo` file that shows the problem helps most (take out anything private first).

## Pull requests

- Keep each one to one change, and say why it's needed.
- Run the checks before you send it: `pnpm typecheck && pnpm lint && pnpm test`, and `pnpm --filter @kedo/app e2e` when you change the app.
- Add or change tests with the code. Comments say what the code does and why, in plain words.
- The formatter and linter are [Biome](https://biomejs.dev) (`pnpm format`); Rust is formatted with `rustfmt` (two spaces).

kedo is developed in a private repository, and this one is updated from it. An accepted pull request is merged here as usual, and applied there the same day (with you as its author), so the next update keeps it.

## Contributor License Agreement

Before your first pull request can be accepted, you agree to the [Contributor License Agreement](https://github.com/printfapp/cla/blob/main/CLA.md) (a bot asks you on the pull request; it takes one comment). You keep the copyright of what you write; the agreement lets Aaron Lu (printf.app) use your contribution in kedo under the AGPL and in its other builds, such as the official downloads, which include parts that aren't published here.
