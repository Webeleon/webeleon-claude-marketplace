import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { spawn } from "child_process";

const SCRIPT_PATH = join(import.meta.dir, "enqueue-session.mjs");

function makeTmpDir() {
  const dir = join(tmpdir(), `enqueue-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeTranscript(dir, lines) {
  const filePath = join(dir, "transcript.ndjson");
  writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join("\n"), "utf8");
  return filePath;
}

function runEnqueue(stdinData, env = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn("node", [SCRIPT_PATH], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d));
    proc.stderr.on("data", (d) => (stderr += d));

    proc.on("close", (code) => resolve({ code, stdout, stderr }));
    proc.on("error", reject);

    proc.stdin.write(JSON.stringify(stdinData));
    proc.stdin.end();
  });
}

describe("enqueue-session.mjs", () => {
  let tmpDir;
  let queueDir;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
    // Clean up any queue files we created (in the real queue dir)
    // We can't easily redirect queue dir, so we verify via stderr output
  });

  test("exits 0 for missing transcript path", async () => {
    const result = await runEnqueue({ transcript_path: null, cwd: "/tmp" });
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain("enqueued");
  });

  test("exits 0 for nonexistent transcript file", async () => {
    const result = await runEnqueue({ transcript_path: "/tmp/nonexistent.ndjson", cwd: "/tmp" });
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain("enqueued");
  });

  test("enqueues a valid transcript and creates job files", async () => {
    const transcriptPath = writeTranscript(tmpDir, [
      { type: "user", content: "Hello", timestamp: "2026-03-10T14:30:00.000Z" },
      { type: "assistant", content: "Hi", timestamp: "2026-03-10T14:35:00.000Z" },
    ]);

    const result = await runEnqueue({ transcript_path: transcriptPath, cwd: "/tmp/my-project" });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("enqueued");

    // Find the job files in the real queue dir
    const homeDir = process.env.HOME || process.env.USERPROFILE;
    queueDir = join(homeDir, ".local", "share", "claude-obsidian", "queue");

    const files = readdirSync(queueDir);
    const jobFiles = files.filter((f) => f.endsWith(".job.json"));
    const transcriptFiles = files.filter((f) => f.endsWith(".transcript.ndjson"));

    // Should have at least one of each (ours)
    expect(jobFiles.length).toBeGreaterThanOrEqual(1);
    expect(transcriptFiles.length).toBeGreaterThanOrEqual(1);

    // Find the most recent job file (the one we just created)
    const latestJob = jobFiles.sort().pop();
    const jobContent = JSON.parse(readFileSync(join(queueDir, latestJob), "utf8"));

    expect(jobContent.version).toBe(1);
    expect(jobContent.cwd).toBe("/tmp/my-project");
    expect(jobContent.session_date).toBe("2026-03-10");
    expect(jobContent.session_start).toBe("2026-03-10T14:30:00.000Z");
    expect(jobContent.session_end).toBe("2026-03-10T14:35:00.000Z");
    expect(jobContent.created_at).toBeTruthy();
    expect(jobContent.transcript_path).toContain(".transcript.ndjson");

    // Verify the transcript was copied
    expect(existsSync(jobContent.transcript_path)).toBe(true);
    const copiedContent = readFileSync(jobContent.transcript_path, "utf8");
    expect(copiedContent).toContain('"Hello"');

    // Clean up the files we created
    try {
      const jobId = latestJob.replace(".job.json", "");
      rmSync(join(queueDir, `${jobId}.job.json`), { force: true });
      rmSync(join(queueDir, `${jobId}.transcript.ndjson`), { force: true });
    } catch {}
  });

  test("extracts timestamps and computes session_date from session start", async () => {
    // Session started before midnight, ended after — should use start date
    const transcriptPath = writeTranscript(tmpDir, [
      { type: "user", content: "Late night coding", timestamp: "2026-03-10T23:50:00.000Z" },
      { type: "assistant", content: "Sure", timestamp: "2026-03-11T00:10:00.000Z" },
    ]);

    const result = await runEnqueue({ transcript_path: transcriptPath, cwd: "/tmp/proj" });
    expect(result.code).toBe(0);

    const homeDir = process.env.HOME || process.env.USERPROFILE;
    queueDir = join(homeDir, ".local", "share", "claude-obsidian", "queue");
    const files = readdirSync(queueDir).filter((f) => f.endsWith(".job.json")).sort();
    const latestJob = files.pop();
    const jobContent = JSON.parse(readFileSync(join(queueDir, latestJob), "utf8"));

    expect(jobContent.session_date).toBe("2026-03-10");
    expect(jobContent.session_start).toBe("2026-03-10T23:50:00.000Z");
    expect(jobContent.session_end).toBe("2026-03-11T00:10:00.000Z");

    // Clean up
    try {
      const jobId = latestJob.replace(".job.json", "");
      rmSync(join(queueDir, `${jobId}.job.json`), { force: true });
      rmSync(join(queueDir, `${jobId}.transcript.ndjson`), { force: true });
    } catch {}
  });

  test("handles transcript without timestamps gracefully", async () => {
    const transcriptPath = writeTranscript(tmpDir, [
      { type: "user", content: "No timestamps" },
      { type: "assistant", content: "OK" },
    ]);

    const result = await runEnqueue({ transcript_path: transcriptPath, cwd: "/tmp/proj" });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("enqueued");

    const homeDir = process.env.HOME || process.env.USERPROFILE;
    queueDir = join(homeDir, ".local", "share", "claude-obsidian", "queue");
    const files = readdirSync(queueDir).filter((f) => f.endsWith(".job.json")).sort();
    const latestJob = files.pop();
    const jobContent = JSON.parse(readFileSync(join(queueDir, latestJob), "utf8"));

    // Should fall back to current date
    expect(jobContent.session_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(jobContent.session_start).toBeTruthy();
    expect(jobContent.session_end).toBeTruthy();

    // Clean up
    try {
      const jobId = latestJob.replace(".job.json", "");
      rmSync(join(queueDir, `${jobId}.job.json`), { force: true });
      rmSync(join(queueDir, `${jobId}.transcript.ndjson`), { force: true });
    } catch {}
  });

  test("completes quickly (under 5 seconds)", async () => {
    const transcriptPath = writeTranscript(tmpDir, [
      { type: "user", content: "Speed test", timestamp: "2026-03-10T14:30:00.000Z" },
    ]);

    const start = Date.now();
    const result = await runEnqueue({ transcript_path: transcriptPath, cwd: "/tmp/proj" });
    const elapsed = Date.now() - start;

    expect(result.code).toBe(0);
    expect(elapsed).toBeLessThan(5000);

    // Clean up
    const homeDir = process.env.HOME || process.env.USERPROFILE;
    queueDir = join(homeDir, ".local", "share", "claude-obsidian", "queue");
    const files = readdirSync(queueDir).filter((f) => f.endsWith(".job.json")).sort();
    const latestJob = files.pop();
    try {
      const jobId = latestJob.replace(".job.json", "");
      rmSync(join(queueDir, `${jobId}.job.json`), { force: true });
      rmSync(join(queueDir, `${jobId}.transcript.ndjson`), { force: true });
    } catch {}
  });
});
