# pi-ops — for agents maintaining this extension

A mini dev-ops **pi extension** that turns GitHub issues into a self-driving
workflow: **worktree → agent → fix + test → open PR → human review**.

For *usage/install/triggering*, see `README.md`. This file is for agents that
**edit the code**.

## Runtime / stack

- **TypeScript, run directly by pi** (Bun-style). No bundler, no build step —
  edit `.ts` files and `/reload` or restart pi to apply changes.
- Uses the `@earendil-works/pi-coding-agent` extension API + `withFileMutationQueue`.
- All ops shell out to the **`git`** and **`gh`** CLI (no git/js libraries).

## Architecture

```
index.ts   extension entry: /pi-ops command registration + pipeline orchestration
run.ts     ops primitives: run(), git worktree lifecycle, gh wrappers, spawnWorker()
agents/worker.md   system prompt for the issue-solving worker
```

- `index.ts` (`runPipeline`) owns the orchestration; `run.ts` is plain,
  reusable building blocks (no pi-AI logic — call it from scripts if needed).
- `run.ts` functions mostly never throw on non-zero exit — they return a
  `RunResult` (`code, stdout, stderr`) and throw only on hard failures
  (e.g. `ghJson`, `gitRoot`, `createPr`).
- `runPipeline` never throws on business failures (worktree error, worker
  exit, push/PR failure) — it returns `PipelineResult` with
  `status: "ready" | "failed" | "skipped" | "error"` so callers report gracefully.

## Invariants — do NOT break

- **The worker agent never commits, pushes, or merges.** The orchestrator owns
  all git. This is enforced in both the task text in `index.ts` and
  `agents/worker.md` — keep them in sync.
- **Never auto-merge / never auto-close the issue.** pi-ops opens a PR and
  stops (pause-for-review). The `Fixes #n` keyword closes the issue only when a
  human merges. `teardownWorktree` runs only *after* the branch is pushed + PR
  opened.
- **Eligibility** = issue is `open` + has the `piops` label + `unassigned`
  (see `isEligible`). `piops` is an explicit opt-in.
- `agents/worker.md` is **read fresh from disk every run** (`loadWorkerPrompt`),
  so editing it takes effect live — re-read, don't cache.
- A failed worker leaves its worktree in place for debugging; it does **not**
  push or open a PR.

## Conventions

- `.ts` imports use explicit filename with extension: `from "./run.ts"`.
- Use `run()` (in `run.ts`) for shelling out; prefer `ghJson<T>` for
  GitHub JSON calls.
- New gh/git helpers belong in `run.ts`; new `/pi-ops` subcommands or pipeline
  logic in `index.ts`.

## Testing / verification

- There is **no unit test suite**. Verify changes by running the extension
  interactively: `/pi-ops run <n>`, `/pi-ops status`, or
  `pi --mode json -p --no-session "/pi-ops check"`.
- `gh` must be authenticated for the target repo and a `pi` binary on PATH
  (used for `spawnWorker`).

## Security

The extension runs a worker with full shell + write access to a repo worktree
and runs `git push` / `gh pr create` on your behalf, but **never merges or
closes**. Only point it at trusted repos; be cautious driving it unattended
(cron/systemd) on untrusted repos (prompt-injection risk via issue bodies).
