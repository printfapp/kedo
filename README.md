# kedo

**Plan to the minute.** A desktop app for planning projects and days: a Gantt chart with links and a critical path, a calendar split by person, routines with checklists, optional tasks, trackers, time tracking and reports by tag and person.

https://github.com/user-attachments/assets/5e15f0d1-dcff-4d4f-94d9-748b83acc15f

▶ [Watch the full 4½-minute tour on YouTube](https://www.youtube.com/watch?v=5qVoRDtePgo): a birthday party planned with the form and as text, re-planned on the Gantt, seen as a network, in a calendar split by person, in reports, routines and trackers.

- **Your plans are a file.** A workspace is a `.kedo` file on your computer: no account, works offline, and you can keep it wherever you keep your files.
- **Scheduled for you.** Tasks follow their links, durations and fixed starts; the critical path and overlaps show as you plan.
- **Routines** that repeat (every day, weekdays, every few days), with per-day checklists, and **trackers** for what happens (water, medicine, sleep, a baby's feeds…).
- **The `kedo` command** works on the same file, from a terminal or from AI assistants such as Claude (MCP).
- **Import / export**: YAML, JSON, CSV, ICS.

## Download

Get the latest version for macOS, Windows or Linux from [Releases](https://github.com/printfapp/kedo/releases/latest). The official downloads update themselves, and include a few features that need kedo's servers; those aren't in this repository.

macOS: the app isn't notarized yet. On first open, right-click kedo in Applications and choose **Open**.

## Build it yourself

You need Node 22.14 (see `.nvmrc`), pnpm 11, Rust 1.92, and [Bun](https://bun.sh) (it compiles the `kedo` command that ships inside the app). The end-to-end tests use Google Chrome.

```sh
pnpm install
pnpm typecheck && pnpm lint && pnpm test   # types, lint, unit tests
pnpm --filter @kedo/app e2e                # end-to-end tests (the desktop app on .kedo files)
pnpm --filter @kedo/app desktop:dev        # run the desktop app
pnpm --filter @kedo/app desktop:build      # build it
```

A build of your own doesn't update itself: build it again for a newer version.

| Folder            | What's in it                                                         |
| ----------------- | -------------------------------------------------------------------- |
| `packages/core`   | scheduling, routines, trackers, reports, quick add, the file formats |
| `packages/client` | a workspace's data (`KedoStore`) and the `.kedo` file store          |
| `packages/ops`    | the operations the `kedo` command and its MCP server offer           |
| `packages/cli`    | the `kedo` command                                                   |
| `app`             | the app (React), and `app/src-tauri` the desktop shell (Tauri)       |

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Copyright © 2026 Aaron Lu, trading as printf.app.

kedo is free software under the [GNU Affero General Public License v3.0](LICENSE). The name "kedo" and its icon aren't covered by it: see [TRADEMARKS.md](TRADEMARKS.md).
