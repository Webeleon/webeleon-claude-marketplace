---
name: setup
description: Configure the Obsidian Daily Notes plugin — set vault path, daily notes folder, and date format
user-invocable: true
allowed-tools: Read, Write, Bash, Glob
---

# Obsidian Daily Notes — Setup

Guide the user through configuring the Obsidian Daily Notes plugin.

## What to configure

The config file is stored at `~/.config/claude-obsidian/config.json` with these fields:

- **vaultPath**: Path to the Obsidian vault (default: `~/Obsidian`)
- **dailyNotesFolder**: Folder within the vault for daily notes (default: `Journal`)
- **dateFormat**: Date format for filenames — `YYYY-MM-DD`, `DD-MM-YYYY`, or `MM-DD-YYYY` (default: `YYYY-MM-DD`)

## Steps

1. Ask the user for their Obsidian vault path. Suggest common locations:
   - `~/Obsidian`
   - `~/Documents/Obsidian`
   - `~/Library/Mobile Documents/iCloud~md~obsidian/Documents` (iCloud sync on macOS)

2. Verify the vault path exists. If not, ask if they want to create it.

3. Ask for the daily notes folder name within the vault (default: `Journal`).

4. Ask for the preferred date format for note filenames (default: `YYYY-MM-DD`).

5. Write the config to `~/.config/claude-obsidian/config.json`:

```json
{
  "vaultPath": "<user-provided-path>",
  "dailyNotesFolder": "<folder-name>",
  "dateFormat": "YYYY-MM-DD"
}
```

6. Verify the full daily notes path exists (e.g., `~/Obsidian/Journal/`). Create it if it doesn't exist and the user approves.

7. Confirm setup is complete and explain that session summaries will now be appended to daily notes automatically.

## 7. Start the background service

The session-end hook only enqueues jobs — a background bun service processes them (calls LM Studio, writes to Obsidian).

Tell the user to start it:

```bash
cd <plugin-root>/service && bun run start
```

To process the backlog once and exit (useful for cron or manual runs):

```bash
cd <plugin-root>/service && bun run index.ts --once
```

The service watches `~/.local/share/claude-obsidian/queue/` for new jobs. It must be running for automatic session logging to work.

To keep it running persistently, the user can use a process manager (e.g. `pm2`, `launchd`, or run it in a tmux/screen session).

## Notes

- Expand `~` to the full home directory path when writing the config
- To log a session, use `/obsidian-daily-notes:log` at the end of a session
- The background service must be running for automatic session-end logging — see step 7
