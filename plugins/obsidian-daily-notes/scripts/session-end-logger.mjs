#!/usr/bin/env node

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "fs";
import { join, basename } from "path";
import { homedir } from "os";
import { request } from "https";

// ── Step 1: Read hook input from stdin ──────────────────────────────────────

const input = JSON.parse(readFileSync("/dev/stdin", "utf8"));
const { transcript_path, cwd } = input;

// ── Step 2: Load config ─────────────────────────────────────────────────────

const configPath = join(homedir(), ".config", "claude-obsidian", "config.json");
let config = {
  vaultPath: join(homedir(), "Obsidian"),
  dailyNotesFolder: "Journal",
  dateFormat: "YYYY-MM-DD",
};

if (existsSync(configPath)) {
  try {
    const userConfig = JSON.parse(readFileSync(configPath, "utf8"));
    config = { ...config, ...userConfig };
  } catch {
    // Use defaults on parse error
  }
}

// Expand ~ in vaultPath
if (config.vaultPath.startsWith("~")) {
  config.vaultPath = join(homedir(), config.vaultPath.slice(1));
}

const dailyNotesDir = join(config.vaultPath, config.dailyNotesFolder);

if (!existsSync(config.vaultPath)) {
  process.stderr.write(
    `[obsidian-daily-notes] Vault path does not exist: ${config.vaultPath}\n`
  );
  process.exit(0);
}

if (!existsSync(dailyNotesDir)) {
  mkdirSync(dailyNotesDir, { recursive: true });
}

// ── Step 3: Parse transcript ────────────────────────────────────────────────

function parseTranscript(filePath) {
  if (!filePath || !existsSync(filePath)) {
    return null;
  }

  const raw = readFileSync(filePath, "utf8").trim();
  const lines = raw.split("\n");
  const userMessages = [];
  const assistantMessages = [];
  const toolResults = [];
  const filesModified = new Set();
  let firstTimestamp = null;
  let lastTimestamp = null;

  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    if (entry.timestamp) {
      const ts = new Date(entry.timestamp);
      if (!firstTimestamp || ts < firstTimestamp) firstTimestamp = ts;
      if (!lastTimestamp || ts > lastTimestamp) lastTimestamp = ts;
    }

    if (entry.type === "user" || entry.role === "user") {
      const content = extractTextContent(entry);
      if (content) userMessages.push(content);
    }

    if (entry.type === "assistant" || entry.role === "assistant") {
      const content = extractTextContent(entry);
      if (content) assistantMessages.push(content);

      const toolUses = extractToolUses(entry);
      for (const tool of toolUses) {
        if (
          tool.name === "Write" ||
          tool.name === "Edit" ||
          tool.name === "NotebookEdit"
        ) {
          const fp = tool.input?.file_path || tool.input?.notebook_path || "";
          if (fp) filesModified.add(basename(fp));
        }
      }
    }

    if (entry.type === "tool_result" || entry.role === "tool") {
      const isError =
        entry.is_error || entry.content?.includes?.("Error") || false;
      toolResults.push({ isError });
    }
  }

  if (userMessages.length === 0) {
    return null;
  }

  const durationMs =
    firstTimestamp && lastTimestamp ? lastTimestamp - firstTimestamp : 0;
  const durationMin = Math.round(durationMs / 60000);

  return {
    rawTranscript: raw,
    userMessages,
    assistantMessages,
    toolResults,
    filesModified: [...filesModified],
    durationMin,
    firstTimestamp,
    lastTimestamp,
  };
}

function extractTextContent(entry) {
  if (typeof entry.content === "string") return entry.content;
  if (Array.isArray(entry.content)) {
    return entry.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
  }
  if (typeof entry.message?.content === "string") return entry.message.content;
  if (Array.isArray(entry.message?.content)) {
    return entry.message.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
  }
  return "";
}

function extractToolUses(entry) {
  const tools = [];
  const content = entry.content || entry.message?.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block.type === "tool_use") {
        tools.push({ name: block.name, input: block.input });
      }
    }
  }
  return tools;
}

const transcript = parseTranscript(transcript_path);

if (!transcript) {
  process.exit(0);
}

// ── Step 4: Generate summary via Anthropic API ──────────────────────────────

const projectName = basename(cwd || "unknown-project");

function buildTranscriptText(transcript) {
  // Send the full raw transcript — Haiku 4.5 supports 200k context
  return transcript.rawTranscript;
}

function callAnthropicAPI(transcriptText) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return Promise.resolve(null);

  const prompt = `You are summarizing a Claude Code session transcript (JSONL format). Write a concise, reflective summary using this EXACT structure:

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

Rules:
- Be specific and concrete. Name actual files, functions, technologies, and errors.
- Be honest in retrospective sections — don't sugarcoat issues or pad empty sections.
- Do not speculate about next steps not implied by the session.
- Output ONLY the summary, no preamble or explanation.

Session transcript:
${transcriptText}`;

  const body = JSON.stringify({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 2048,
    messages: [{ role: "user", content: prompt }],
  });

  return new Promise((resolve) => {
    const req = request(
      {
        hostname: "api.anthropic.com",
        path: "/v1/messages",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(data);
            const text = parsed.content?.[0]?.text;
            resolve(text || null);
          } catch {
            resolve(null);
          }
        });
      }
    );

    req.on("error", () => resolve(null));
    req.setTimeout(30000, () => {
      req.destroy();
      resolve(null);
    });
    req.write(body);
    req.end();
  });
}

const transcriptText = buildTranscriptText(transcript);
const summary = await callAnthropicAPI(transcriptText);

// ── Step 5: Format the daily note entry ─────────────────────────────────────

function formatTime(date) {
  if (!date) {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  }
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function formatDuration(minutes) {
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `~${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins > 0 ? `~${hours}h ${mins}m` : `~${hours}h`;
}

function buildEntry() {
  const time = formatTime(transcript.firstTimestamp);
  const duration = formatDuration(transcript.durationMin);
  const files = transcript.filesModified.length
    ? `\n\n**Files modified**: ${transcript.filesModified.join(", ")}`
    : "";

  let body;
  if (summary) {
    body = summary;
  } else {
    // Fallback: same template structure without AI summarization
    const firstUserMsg = transcript.userMessages[0] || "Unknown";
    const goalSnippet =
      firstUserMsg.length > 120
        ? firstUserMsg.slice(0, 120) + "..."
        : firstUserMsg;

    body = `**Goal**: ${goalSnippet}

**What was achieved**:
- Session completed (${transcript.userMessages.length} user messages, ${transcript.toolResults.length} tool calls)

**What worked**:
- Nothing notable

**What went wrong**:
- Nothing notable

**What we can do better**:
- Nothing notable

**Outcome**: Session ended (no API key available for detailed summary)

**Next steps**:
- None`;
  }

  return `### ${time} - ${projectName} (${duration})

${body}${files}

---
`;
}

const entry = buildEntry();

// ── Step 6: Append to daily note ────────────────────────────────────────────

function formatDate(date, format) {
  const y = String(date.getFullYear());
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");

  switch (format) {
    case "DD-MM-YYYY":
      return `${d}-${m}-${y}`;
    case "MM-DD-YYYY":
      return `${m}-${d}-${y}`;
    default:
      return `${y}-${m}-${d}`;
  }
}

const today = new Date();
const dateStr = formatDate(today, config.dateFormat);
const notePath = join(dailyNotesDir, `${dateStr}.md`);

const HEADING = "## Claude Code Sessions";

const frontmatter = `---
date: ${dateStr}
---

`;

if (!existsSync(notePath)) {
  writeFileSync(notePath, `${frontmatter}${HEADING}\n\n${entry}`, "utf8");
} else {
  let content = readFileSync(notePath, "utf8");

  if (content.includes(HEADING)) {
    const headingIndex = content.indexOf(HEADING);
    const insertPos = headingIndex + HEADING.length;
    content =
      content.slice(0, insertPos) + "\n\n" + entry + content.slice(insertPos);
  } else {
    if (!content.endsWith("\n")) content += "\n";
    content += `\n${HEADING}\n\n${entry}`;
  }

  writeFileSync(notePath, content, "utf8");
}

process.stderr.write(
  `[obsidian-daily-notes] Session logged to ${notePath}\n`
);
