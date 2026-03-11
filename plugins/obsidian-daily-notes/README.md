# obsidian-daily-notes

A Claude Code plugin that automatically logs reflective session summaries to your Obsidian daily notes.

## How It Works

When a Claude Code session ends, a hook enqueues a job to a file-based queue. A background bun service watches the queue, processes each job by calling LM Studio for AI-powered summarization, and writes the result to your Obsidian daily note.

```
Session ends → enqueue-session.mjs (< 1s)
                 ↓
           ~/.local/share/claude-obsidian/queue/
           {jobId}.job.json + {jobId}.transcript.ndjson
                 ↓
           bun service (watching queue dir)
           → parse transcript → LM Studio → Obsidian daily note
```

### Why a Queue?

The previous architecture ran everything synchronously in the session-end hook. LM Studio summarization takes 30-120s, which exceeded the hook's timeout. The queue decouples the fast enqueue (< 1s) from the slow processing.

## Setup

### 1. Configure Obsidian Settings

Run `/obsidian-daily-notes:setup` in Claude Code, or manually create `~/.config/claude-obsidian/config.json`:

```json
{
  "vaultPath": "~/Obsidian",
  "dailyNotesFolder": "Journal",
  "dateFormat": "YYYY-MM-DD"
}
```

- **vaultPath**: Path to your Obsidian vault
- **dailyNotesFolder**: Subfolder for daily notes (created automatically if missing)
- **dateFormat**: `YYYY-MM-DD`, `DD-MM-YYYY`, or `MM-DD-YYYY`

### 2. Start the Background Service

```bash
cd plugins/obsidian-daily-notes/service
bun run start
```

The service watches `~/.local/share/claude-obsidian/queue/` for new jobs and processes them sequentially.

#### Options

- **`--once`**: Process the current backlog and exit (useful for cron or manual runs)

  ```bash
  bun run index.ts --once
  ```

#### Keeping It Running

Use any process manager:

- **tmux/screen**: Run `bun run start` in a persistent session
- **pm2**: `pm2 start "bun run start" --name claude-obsidian`
- **launchd** (macOS): Create a plist for auto-start on login

### 3. Verify

End a Claude Code session and check:

1. Job files appear in `~/.local/share/claude-obsidian/queue/`
2. The service picks up and processes the job
3. Your Obsidian daily note gets a new entry under `## Claude Code Sessions`

## Directory Structure

```
plugins/obsidian-daily-notes/
├── .claude-plugin/
│   └── plugin.json          # Plugin metadata (v2.0.0)
├── hooks/
│   └── hooks.json            # SessionEnd hook → enqueue-session.mjs
├── scripts/
│   ├── enqueue-session.mjs       # Fast enqueue script (Node.js, no deps)
│   └── enqueue-session.test.mjs  # Integration tests for enqueue
├── service/
│   ├── package.json          # Bun project config
│   ├── index.ts              # Queue watcher service entry point
│   ├── processor.ts          # Job processing pipeline
│   └── processor.test.ts     # Unit tests for processor
└── skills/
    ├── log/SKILL.md          # /obsidian-daily-notes:log slash command
    └── setup/SKILL.md        # /obsidian-daily-notes:setup slash command
```

## Queue Structure

```
~/.local/share/claude-obsidian/
├── queue/                    # Pending jobs
│   ├── {timestamp}-{hex}.job.json
│   └── {timestamp}-{hex}.transcript.ndjson
└── failed/                   # Jobs that failed after 3 retries
```

### Job File Format

```json
{
  "version": 1,
  "created_at": "2026-03-10T14:30:00.000Z",
  "transcript_path": "~/.local/share/claude-obsidian/queue/1741612200000-a1b2c3d4.transcript.ndjson",
  "cwd": "/Users/j/projects/my-project",
  "session_date": "2026-03-10",
  "session_start": "2026-03-10T14:30:00.000Z",
  "session_end": "2026-03-10T15:45:00.000Z"
}
```

## Processing Pipeline

For each job, the service:

1. Loads config from `~/.config/claude-obsidian/config.json`
2. Parses the transcript (extracts messages, tool uses, timestamps, modified files)
3. Calls LM Studio (`http://127.0.0.1:1234/v1/messages`) for AI summarization
4. Writes a structured entry to the Obsidian daily note
5. On success: deletes job + transcript files
6. On failure: retries up to 3 times, then writes a fallback template entry and moves the job to `failed/`

### Fallback Behavior

If LM Studio is unavailable after 3 retries, the service still writes an entry to Obsidian using a basic template (goal from first user message, message/tool counts). The job files are moved to `failed/` for record-keeping.

### Midnight Boundary

The `session_date` is derived from the session's first timestamp, not the current time. A session starting at 23:50 logs to that day's note even if it ends after midnight.

## Daily Note Entry Format

```markdown
### 14:30 - my-project (~15 min)

**Goal**: Fix the authentication bug in the login flow

**What was achieved**:
- Fixed the null check in auth.ts
- Added proper error handling for expired tokens

**What worked**:
- Using grep to find all auth-related files quickly

**What went wrong**:
- Nothing notable

**What we can do better**:
- Nothing notable

**Outcome**: Completed successfully

**Next steps**:
- None

**Files modified**: auth.ts, login.ts

---
```

## Running Tests

```bash
cd plugins/obsidian-daily-notes/service

# Run processor unit tests
bun test

# Run all tests (processor + enqueue integration)
bun run test:all
```

## Manual Session Logging

Use `/obsidian-daily-notes:log` during a session to manually write a summary (uses Claude's own context instead of LM Studio).

## Requirements

- [Bun](https://bun.sh) runtime for the background service
- [LM Studio](https://lmstudio.ai) running locally on port 1234 for AI summarization (falls back to template if unavailable)
- An Obsidian vault with a daily notes folder
