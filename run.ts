/**
 * pi-ops runtime helpers: shell, git worktree lifecycle, and GitHub (gh) wrappers.
 * All operations shell out to git / gh. These are the "ops" building blocks.
 */

import { spawn, execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run a command, returning stdout/stderr/exit code. Never throws on non-zero. */
export function run(cmd: string, args: string[], cwd?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { cwd, shell: false });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
    proc.on("error", (err) => resolve({ code: -1, stdout, stderr: err.message }));
  });
}

/** Run gh with a timeout and lift its JSON output. */
export async function ghJson<T>(cwd: string, args: string[]): Promise<T> {
  const r = await run("gh", args, cwd);
  if (r.code !== 0) throw new Error(`gh ${args.join(" ")} failed:\n${r.stderr.trim()}`);
  return JSON.parse(r.stdout) as T;
}

// ---------------------------------------------------------------------------
// git
// ---------------------------------------------------------------------------

export async function gitRoot(cwd: string): Promise<string> {
  const r = await run("git", ["rev-parse", "--show-toplevel"], cwd);
  if (r.code !== 0) throw new Error(`Not a git repository: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

export function currentBranch(cwd: string): Promise<string> {
  return run("git", ["rev-parse", "--abbrev-ref", "HEAD"], cwd).then((r) => r.stdout.trim());
}

export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "issue"
  );
}

export interface WorktreeRef {
  branch: string;
  worktreePath: string;
}

export function makeRef(issueNumber: number, title: string, baseDir?: string): WorktreeRef {
  const slug = slugify(title);
  const dir = baseDir ?? path.join(os.tmpdir(), "pi-ops");
  return {
    branch: `fix/${issueNumber}-${slug}`,
    worktreePath: path.join(dir, `issue-${issueNumber}-${slug}`),
  };
}

/** Create a branched worktree at ref.worktreePath, based off `base` (default main). */
export async function createWorktree(
  repoRoot: string,
  ref: WorktreeRef,
  base = "main",
): Promise<void> {
  // Clear any leftover worktree dir from a failed prior run.
  await run("git", ["worktree", "remove", "--force", ref.worktreePath], repoRoot);
  await fs.promises.rm(ref.worktreePath, { recursive: true, force: true });

  const r = await run(
    "git",
    ["worktree", "add", "-b", ref.branch, ref.worktreePath, base],
    repoRoot,
  );
  if (r.code !== 0) throw new Error(`git worktree add failed:\n${r.stderr.trim()}`);
}

/** Merge ref.branch into `main`, preferring fast-forward. Fails hard on conflict. */
export async function mergeToMain(repoRoot: string, ref: WorktreeRef, main = "main"): Promise<void> {
  const co = await run("git", ["checkout", main], repoRoot);
  if (co.code !== 0) throw new Error(`git checkout ${main} failed:\n${co.stderr.trim()}`);

  let m = await run("git", ["merge", "--ff-only", ref.branch], repoRoot);
  if (m.code !== 0) {
    m = await run("git", ["merge", "--no-ff", "-m", `Merge ${ref.branch}`, ref.branch], repoRoot);
  }
  if (m.code !== 0) {
    throw new Error(`git merge ${ref.branch} into ${main} failed (conflicts?):\n${m.stderr.trim()}`);
  }
}

/** Remove the worktree and delete the branch after a successful merge. */
export async function teardownWorktree(repoRoot: string, ref: WorktreeRef): Promise<void> {
  await run("git", ["worktree", "remove", "--force", ref.worktreePath], repoRoot);
  await fs.promises.rm(ref.worktreePath, { recursive: true, force: true });
  await run("git", ["branch", "-D", ref.branch], repoRoot);
}

// ---------------------------------------------------------------------------
// GitHub (gh)
// ---------------------------------------------------------------------------

export interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  assignees: { login: string }[];
  labels: { name: string }[];
  state: string;
}

export async function listOpenIssues(cwd: string): Promise<GhIssue[]> {
  return ghJson<GhIssue[]>(cwd, [
    "issue", "list", "--state", "open",
    "--json", "number,title,body,assignees,labels,state",
    "--limit", "50",
  ]);
}

export async function getIssue(cwd: string, number: number): Promise<GhIssue> {
  return ghJson<GhIssue>(cwd, [
    "issue", "view", String(number),
    "--json", "number,title,body,assignees,labels,state",
  ]);
}

export async function getGhUser(cwd: string): Promise<string> {
  const r = await run("gh", ["api", "user", "--jq", ".login"], cwd);
  if (r.code !== 0) throw new Error(`gh api user failed:\n${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** Assign the issue to a user (documents the orchestrator is on it, and dedupes). */
export async function assignIssue(cwd: string, number: number, user: string): Promise<void> {
  const r = await run("gh", ["issue", "edit", String(number), "--add-assignee", user], cwd);
  if (r.code !== 0) throw new Error(`gh issue edit --add-assignee failed:\n${r.stderr.trim()}`);
}

export async function commentIssue(cwd: string, number: number, body: string): Promise<void> {
  const r = await run("gh", ["issue", "comment", String(number), "--body", body], cwd);
  if (r.code !== 0) throw new Error(`gh issue comment failed:\n${r.stderr.trim()}`);
}

export async function closeIssue(
  cwd: string,
  number: number,
  closeReason: "completed" | "not_planned" = "completed",
): Promise<void> {
  const r = await run(
    "gh", ["issue", "close", String(number), "--reason", closeReason],
    cwd,
  );
  if (r.code !== 0) throw new Error(`gh issue close failed:\n${r.stderr.trim()}`);
}

export interface PrResult {
  url: string;
  number: number;
}

/** Push the branch and set upstream, run from the worktree where it's checked out. */
export async function pushBranch(worktreeCwd: string, branch: string): Promise<void> {
  const r = await run(
    "git",
    ["push", "-u", "origin", branch],
    worktreeCwd,
  );
  if (r.code !== 0)
    throw new Error(
      `git push ${branch} failed (is there a remote with push access?):\n${r.stderr.trim()}`,
    );
}

/** Open a pull request and return its URL + number. Never auto-merges. */
export async function createPr(
  cwd: string,
  opts: { base: string; head: string; title: string; body: string },
): Promise<PrResult> {
  const r = await run(
    "gh",
    [
      "pr", "create",
      "--base", opts.base,
      "--head", opts.head,
      "--title", opts.title,
      "--body", opts.body,
      "--json", "url,number",
    ],
    cwd,
  );
  if (r.code !== 0) throw new Error(`gh pr create failed:\n${r.stderr.trim()}`);
  const parsed = JSON.parse(r.stdout) as { url: string; number: number };
  if (!parsed.url) throw new Error(`gh pr create returned no URL:\n${r.stderr.trim()}`);
  return { url: parsed.url, number: parsed.number };
}

// ---------------------------------------------------------------------------
// pi subprocess (worker spawn)
// ---------------------------------------------------------------------------

export interface WorkerResult {
  code: number;
  output: string;
  stderr: string;
  model?: string;
}

/** Resolve the pi executable, mirroring the subagent example. */
export function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const currentScript = process.argv[1];
  const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
  if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
    return { command: process.execPath, args: [currentScript, ...args] };
  }
  const execName = path.basename(process.execPath).toLowerCase();
  const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
  if (!isGenericRuntime) return { command: process.execPath, args };
  return { command: "pi", args };
}

export interface SpawnWorkerOptions {
  cwd: string;
  systemPrompt: string;
  task: string;
  model?: string;
  onProgress?: (text: string) => void;
}

/**
 * Spawn a fresh, isolated `pi` process in JSON mode to act as the worker for
 * one issue. Streams structured progress and returns the final output.
 */
export function spawnWorker(opts: SpawnWorkerOptions): Promise<WorkerResult> {
  return new Promise(async (resolve) => {
    const args: string[] = ["--mode", "json", "-p", "--no-session"];
    if (opts.model) args.push("--model", opts.model);

    let tmpDir: string | null = null;
    let tmpPrompt: string | null = null;
    if (opts.systemPrompt.trim()) {
      tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-ops-"));
      tmpPrompt = path.join(tmpDir, "system.md");
      await withFileMutationQueue(tmpPrompt, async () => {
        await fs.promises.writeFile(tmpPrompt!, opts.systemPrompt, { encoding: "utf-8", mode: 0o600 });
      });
      args.push("--append-system-prompt", tmpPrompt);
    }

    args.push(`Task: ${opts.task}`);

    const result: WorkerResult = { code: 0, output: "", stderr: "", model: opts.model };
    const invocation = getPiInvocation(args);
    const proc = spawn(invocation.command, invocation.args, {
      cwd: opts.cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let buffer = "";
    const processLine = (line: string) => {
      if (!line.trim()) return;
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event.type === "message_end" && event.message) {
        const msg = event.message;
        if (msg.role === "assistant") {
          if (msg.model) result.model = msg.model;
          for (const part of msg.content ?? []) {
            if (part.type === "text") result.output = part.text;
          }
          opts.onProgress?.(result.output || "(working...)");
        }
      }
    };
    proc.stdout.on("data", (d) => {
      buffer += d.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) processLine(line);
    });
    proc.stderr.on("data", (d) => (result.stderr += d.toString()));
    proc.on("close", (code) => {
      if (buffer.trim()) processLine(buffer);
      resolve({ ...result, code: code ?? -1 });
    });
    proc.on("error", (err) => resolve({ ...result, code: -1, stderr: err.message }));
  });
}
