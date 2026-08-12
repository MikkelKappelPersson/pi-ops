# pi-ops

A mini dev-ops extension for **pi** that turns GitHub issues into a self-driving
workflow: **worktree → agent → fix + test → merge → report**.

```
/issues opened ──► branched worktree ──► pi worker agent ──► fix + test ──► push + open PR ──► your review & merge
```

## What it does

For each eligible open issue, the extension:

1. **Creates a branched worktree** named after the issue (`fix/<n>-<slug>`).
2. **Spawns an isolated pi worker** in that worktree (own context window) with a
   prompt to fix the issue, add a regression test, and get the suite green.
3. **Pushes the branch and opens a pull request** prefixed with `Fixes #n`.
4. **Stops there** — it does *not* merge. The worktree is cleaned up and the PR
   is handed to you for review (**pause-for-review**).
5. When *you* merge the PR, GitHub auto-closes the issue via the `Fixes #n`
   keyword.

A worker that fails leaves its worktree in place for manual debugging and does
**not** push or open a PR.

## Install

Already in `~/.pi/agent/extensions/pi-ops/`, so pi auto-discovers it on the next
start or `/reload`.

Requires the **GitHub CLI (`gh`)** authenticated for the target repo, and a `pi`
binary on your PATH (used to spawn the worker).

## Usage

Inside an interactive pi session (from the repo):

| Command | Action |
|---------|--------|
| `/pi-ops check` | Process all **eligible** open issues, one by one. Adds the `piops` label to an issue to opt in; eligible = **open + labelled `piops` + unassigned**. Self-assigns each first, opens a PR per issue, then stops for your review. |
| `/pi-ops run <n>` | Run the full pipeline on issue `#n` (worktree → fix → PR). |
| `/pi-ops status` | Show current worktree list. |

A successful run ends with a notify like `PR ready for review → https://github.com/...`.
Review and merge it yourself — pi-ops never merges or closes issues automatically.

## Triggering automatically (always-on)

pi itself isn't a daemon, so "listen for new issues" needs external glue. Two
options:

### 1. systemd timer (headless, recommended)

A timer runs `pi` in JSON mode with the extension loaded, then sends a message
that makes the pipeline run:

```bash
# /etc/systemd/system/pi-ops.service
[Unit]
Description=pi-ops issue sweep
[Service]
Type=oneshot
WorkingDirectory=/path/to/repo
ExecStart=pi --mode json -p --no-session /pi-ops check
```

```ini
# /etc/systemd/system/pi-ops.timer
[Timer]
OnBootSec=5min
OnUnitActiveSec=15min
[Install]
WantedBy=timers.target
```

```bash
systemctl enable --now pi-ops.timer
```

### 2. GitHub webhook / Action

A workflow that runs `pi --mode json -p "/pi-ops run ${{ github.event.issue.number }}"`
when an `issues: opened` event occurs (on a box that can reach the repo + `gh`).

You can also call the exported `runPipeline(issue, opts)` from another script to
embed the workflow directly.

## Configuration

Everything is currently configured via the code (`run.ts`, `index.ts`):

- **Default branch** for the PR base → `main` (change `mainBranch` in `runPipeline` calls).
- **Worktree location** → `/tmp/pi-ops/` (set `baseDir` in `makeRef`).
- **Eligibility** → an issue must be **open**, carry the **`piops` label**, and be **unassigned** (see `isEligible`).
  - To hand an issue to pi-ops, a maintainer adds the `piops` label: `gh issue edit <n> --add-label piops`.
  - This is an explicit opt-in, so issues opened by other maintainers are never auto-processed unless they tag them.
- **Merge** → never automatic. pi-ops opens a PR and stops; you review and merge, and the `Fixes #n` closes the issue.

## Security notes

- This extension runs the worker agent with full shell + write access to a
  worktree of your repo, and it runs `git push`/`gh pr create` on your behalf.
  **Only point it at trusted repos.**
- The worker prompt deliberately forbids committing/merging — the orchestrator
  owns git — but a prompt-injected malicious issue body is still a risk in
  unattended/cron mode. Prefer interactive `/pi-ops` for untrusted repos.
- pi-ops **never merges automatically** — it opens a PR and waits for your
  review. That both fits the workflow and removes the auto-merge risk.
- Pushing requires a `git` remote you can write to (gh handles auth for https).

## Project layout

```
~/.pi/agent/extensions/pi-ops/
├── index.ts      # extension entry: /pi-ops commands + pipeline orchestration
├── run.ts        # git worktree lifecycle, gh wrappers, worker subprocess spawn
├── agents/
│   └── worker.md # system prompt for the issue-solving worker
└── README.md
```
