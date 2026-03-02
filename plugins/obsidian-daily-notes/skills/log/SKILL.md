---
name: log
description: Log a summary of the current Claude Code session to your Obsidian daily note
user-invocable: true
allowed-tools: Read, Write, Edit, Bash
---

# Obsidian Daily Notes — Log Session

Log a reflective summary of the current Claude Code session to the user's Obsidian daily note.

## Steps

### 1. Read config

Read `~/.config/claude-obsidian/config.json`. If it does not exist, tell the user to run `/obsidian-daily-notes:setup` first and stop.

The config contains:
- `vaultPath` — absolute path to the Obsidian vault
- `dailyNotesFolder` — subfolder for daily notes (e.g. `Journal`)
- `dateFormat` — one of `YYYY-MM-DD`, `DD-MM-YYYY`, `MM-DD-YYYY`

### 2. Determine today's filename

Format today's date using the configured `dateFormat` and build the full file path:
`{vaultPath}/{dailyNotesFolder}/{formattedDate}.md`

### 3. Summarize the current session

You already have the full conversation context. Write a summary using this exact structure:

```
**Goal**: <one sentence — what the user set out to do>

**What was achieved**:
- <2-6 bullet points of concrete results and accomplishments>

**What worked**:
- <1-3 bullet points — approaches, tools, or decisions that went well>

**What went wrong**:
- <1-3 bullet points — errors, dead ends, or unexpected issues encountered>
- If nothing went wrong, write "Nothing notable"

**What we can do better**:
- <1-3 bullet points — improvements, shortcuts, or alternative approaches for next time>
- If nothing comes to mind, write "Nothing notable"

**Outcome**: <one sentence — completed, partially done, blocked, etc.>

**Next steps**:
- <remaining work or follow-ups clearly implied by the session, or "None">
```

Rules:
- Be specific and concrete. Name actual files, functions, technologies, and errors.
- Be honest in retrospective sections — don't sugarcoat issues or pad empty sections.
- Do not speculate about next steps not implied by the session.

### 4. Determine project name and timing

- **Project name**: the basename of the current working directory
- **Time**: current time formatted as `HH:MM`
- **Duration**: estimate the session duration from conversation context; format as `~Xmin` or `~Xh Ym`

### 5. Collect modified files

List the files you modified during this session (basename only, comma-separated). Only include files you actually wrote to or edited.

### 6. Format the entry

```
### HH:MM - projectName (~duration)

**Goal**: ...

**What was achieved**:
- ...

**What worked**:
- ...

**What went wrong**:
- ...

**What we can do better**:
- ...

**Outcome**: ...

**Next steps**:
- ...

**Files modified**: file1.ts, file2.md, ...

---
```

If no files were modified, omit the "Files modified" line.

### 7. Write to the daily note

- If the daily note file **does not exist**, create it with this content:

```
---
date: {formattedDate}
---

## Claude Code Sessions

{entry}
```

- If the file **exists and contains `## Claude Code Sessions`**, use the Edit tool to insert the entry immediately after the `## Claude Code Sessions` heading (add a blank line, then the entry).

- If the file **exists but does not contain `## Claude Code Sessions`**, append the heading and entry at the end of the file.

### 8. Confirm

Tell the user the entry was logged and show the file path.
