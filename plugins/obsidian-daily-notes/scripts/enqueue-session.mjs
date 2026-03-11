#!/usr/bin/env node

import { readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { randomBytes } from "crypto";

const QUEUE_DIR = join(homedir(), ".local", "share", "claude-obsidian", "queue");

// Read hook input from stdin
const input = JSON.parse(readFileSync("/dev/stdin", "utf8"));
const { transcript_path, cwd } = input;

if (!transcript_path || !existsSync(transcript_path)) {
  process.exit(0);
}

// Ensure queue directory exists
mkdirSync(QUEUE_DIR, { recursive: true });

// Generate job ID: timestamp-randomhex
const jobId = `${Date.now()}-${randomBytes(4).toString("hex")}`;

// Copy transcript to queue (it may be cleaned up by Claude Code)
const transcriptDest = join(QUEUE_DIR, `${jobId}.transcript.ndjson`);
copyFileSync(transcript_path, transcriptDest);

// Extract session start/end timestamps from transcript
let sessionStart = null;
let sessionEnd = null;

const raw = readFileSync(transcript_path, "utf8").trim();
const lines = raw.split("\n");
for (const line of lines) {
  try {
    const entry = JSON.parse(line);
    if (entry.timestamp) {
      const ts = entry.timestamp;
      if (!sessionStart || ts < sessionStart) sessionStart = ts;
      if (!sessionEnd || ts > sessionEnd) sessionEnd = ts;
    }
  } catch {
    continue;
  }
}

// Use session start date for daily note (handles midnight boundary correctly)
const sessionDate = sessionStart
  ? new Date(sessionStart).toISOString().slice(0, 10)
  : new Date().toISOString().slice(0, 10);

// Write job file
const job = {
  version: 1,
  created_at: new Date().toISOString(),
  transcript_path: transcriptDest,
  cwd: cwd || process.cwd(),
  session_date: sessionDate,
  session_start: sessionStart || new Date().toISOString(),
  session_end: sessionEnd || new Date().toISOString(),
};

writeFileSync(join(QUEUE_DIR, `${jobId}.job.json`), JSON.stringify(job, null, 2), "utf8");

process.stderr.write(`[obsidian-daily-notes] Job ${jobId} enqueued\n`);
