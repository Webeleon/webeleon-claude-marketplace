import { watch, readdirSync, existsSync, mkdirSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { processJob } from "./processor";

const QUEUE_DIR = join(homedir(), ".local", "share", "claude-obsidian", "queue");
const POLL_INTERVAL = 30_000;
const once = process.argv.includes("--once");

mkdirSync(QUEUE_DIR, { recursive: true });

let processing = false;
let shutdownRequested = false;

function getPendingJobs(): string[] {
  try {
    return readdirSync(QUEUE_DIR)
      .filter((f) => f.endsWith(".job.json"))
      .sort() // oldest first (timestamp prefix)
      .map((f) => join(QUEUE_DIR, f));
  } catch {
    return [];
  }
}

async function processQueue(): Promise<void> {
  if (processing || shutdownRequested) return;
  processing = true;

  try {
    while (!shutdownRequested) {
      const jobs = getPendingJobs();
      if (jobs.length === 0) break;

      for (const jobPath of jobs) {
        if (shutdownRequested) break;
        try {
          await processJob(jobPath);
        } catch (e: any) {
          console.error(`[obsidian-daily-notes] Unexpected error processing ${jobPath}: ${e.message}`);
        }
      }
    }
  } finally {
    processing = false;
  }
}

// Graceful shutdown
function shutdown(signal: string): void {
  console.log(`[obsidian-daily-notes] Received ${signal}, shutting down gracefully...`);
  shutdownRequested = true;
  // If not processing, exit immediately
  if (!processing) process.exit(0);
  // Otherwise, the processing loop will exit and we'll clean up
  const forceTimeout = setTimeout(() => {
    console.log("[obsidian-daily-notes] Forcing exit after timeout");
    process.exit(1);
  }, 30_000);
  forceTimeout.unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

if (once) {
  // Process backlog and exit
  console.log("[obsidian-daily-notes] Running in --once mode");
  await processQueue();
  console.log("[obsidian-daily-notes] Backlog processed, exiting");
  process.exit(0);
} else {
  console.log(`[obsidian-daily-notes] Watching ${QUEUE_DIR}`);

  // Process any existing backlog
  await processQueue();

  // Watch for new jobs via fs.watch
  try {
    watch(QUEUE_DIR, (eventType, filename) => {
      if (filename?.endsWith(".job.json")) {
        processQueue();
      }
    });
  } catch (e: any) {
    console.error(`[obsidian-daily-notes] fs.watch failed: ${e.message}, using polling only`);
  }

  // Polling fallback (also handles cases fs.watch misses)
  setInterval(() => {
    processQueue();
  }, POLL_INTERVAL);
}
