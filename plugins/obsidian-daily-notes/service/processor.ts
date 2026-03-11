import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, renameSync } from "fs";
import { join, basename } from "path";
import { homedir } from "os";

export interface Job {
  version: number;
  created_at: string;
  transcript_path: string;
  cwd: string;
  session_date: string;
  session_start: string;
  session_end: string;
}

export interface Config {
  vaultPath: string;
  dailyNotesFolder: string;
  dateFormat: string;
}

export interface Transcript {
  rawTranscript: string;
  userMessages: string[];
  assistantMessages: string[];
  toolResults: { isError: boolean }[];
  filesModified: string[];
  durationMin: number;
  firstTimestamp: Date | null;
  lastTimestamp: Date | null;
}

// ── Config ──────────────────────────────────────────────────────────────────

function loadConfig(): Config {
  const configPath = join(homedir(), ".config", "claude-obsidian", "config.json");
  const defaults: Config = {
    vaultPath: join(homedir(), "Obsidian"),
    dailyNotesFolder: "Journal",
    dateFormat: "YYYY-MM-DD",
  };

  if (existsSync(configPath)) {
    try {
      const userConfig = JSON.parse(readFileSync(configPath, "utf8"));
      return { ...defaults, ...userConfig };
    } catch {
      // Use defaults on parse error
    }
  }
  return defaults;
}

function expandPath(p: string): string {
  return p.startsWith("~") ? join(homedir(), p.slice(1)) : p;
}

// ── Transcript Parsing ──────────────────────────────────────────────────────

export function extractTextContent(entry: any): string {
  if (typeof entry.content === "string") return entry.content;
  if (Array.isArray(entry.content)) {
    return entry.content
      .filter((block: any) => block.type === "text")
      .map((block: any) => block.text)
      .join("\n");
  }
  if (typeof entry.message?.content === "string") return entry.message.content;
  if (Array.isArray(entry.message?.content)) {
    return entry.message.content
      .filter((block: any) => block.type === "text")
      .map((block: any) => block.text)
      .join("\n");
  }
  return "";
}

export function extractToolUses(entry: any): { name: string; input: any }[] {
  const tools: { name: string; input: any }[] = [];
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

export function parseTranscript(filePath: string): Transcript | null {
  if (!filePath || !existsSync(filePath)) return null;

  const raw = readFileSync(filePath, "utf8").trim();
  const lines = raw.split("\n");
  const userMessages: string[] = [];
  const assistantMessages: string[] = [];
  const toolResults: { isError: boolean }[] = [];
  const filesModified = new Set<string>();
  let firstTimestamp: Date | null = null;
  let lastTimestamp: Date | null = null;

  for (const line of lines) {
    let entry: any;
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

      for (const tool of extractToolUses(entry)) {
        if (tool.name === "Write" || tool.name === "Edit" || tool.name === "NotebookEdit") {
          const fp = tool.input?.file_path || tool.input?.notebook_path || "";
          if (fp) filesModified.add(basename(fp));
        }
      }
    }

    if (entry.type === "tool_result" || entry.role === "tool") {
      const isError = entry.is_error || entry.content?.includes?.("Error") || false;
      toolResults.push({ isError });
    }
  }

  if (userMessages.length === 0) return null;

  const durationMs = firstTimestamp && lastTimestamp ? lastTimestamp.getTime() - firstTimestamp.getTime() : 0;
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

// ── Transcript Condensing ───────────────────────────────────────────────────

const CHAR_BUDGET = 400_000;

export function buildTranscriptText(transcript: Transcript): string {
  const lines = transcript.rawTranscript.split("\n");
  const parts: string[] = [];

  for (const line of lines) {
    let entry: any;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    const role = entry.type || entry.role;

    if (role === "user") {
      const text = extractTextContent(entry);
      if (text) parts.push(`[user]\n${text}`);
    } else if (role === "assistant") {
      const text = extractTextContent(entry);
      if (text) parts.push(`[assistant]\n${text}`);

      for (const tool of extractToolUses(entry)) {
        const key = tool.input?.file_path || tool.input?.command || tool.input?.pattern || "";
        parts.push(`[tool_use] ${tool.name}${key ? `: ${key}` : ""}`);
      }
    } else if (role === "tool_result" || role === "tool") {
      const isError = entry.is_error || entry.content?.includes?.("Error") || false;
      parts.push(`[tool_result] ${isError ? "[ERROR]" : "[OK]"}`);
    }
  }

  const condensed = parts.join("\n\n");

  if (condensed.length <= CHAR_BUDGET) return condensed;

  const headSize = Math.floor(CHAR_BUDGET * 0.4);
  const tailSize = Math.floor(CHAR_BUDGET * 0.4);
  const head = condensed.slice(0, headSize);
  const tail = condensed.slice(-tailSize);
  const droppedChars = condensed.length - headSize - tailSize;
  return `${head}\n\n[... ${droppedChars} characters truncated ...]\n\n${tail}`;
}

// ── LM Studio API ───────────────────────────────────────────────────────────

async function callLMStudio(transcriptText: string): Promise<string | null> {
  const prompt = `You are summarizing a Claude Code session transcript. Write a concise, reflective summary using this EXACT structure:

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
    model: "qwen/qwen3.5-35b-a3b",
    max_tokens: 8192,
    messages: [{ role: "user", content: prompt }],
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180_000);

  try {
    const res = await fetch("http://127.0.0.1:1234/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: controller.signal,
    });

    const data = await res.json();

    if (data.error) {
      console.error(`[obsidian-daily-notes] API error: ${data.error.type}: ${data.error.message}`);
      return null;
    }

    const rawText = data.content?.[0]?.text;
    const text = rawText ? rawText.replace(/<think>[\s\S]*?<\/think>/g, "").trim() : null;

    if (!text) {
      console.error(`[obsidian-daily-notes] API returned no content (status ${res.status})`);
    }

    return text || null;
  } catch (e: any) {
    if (e.name === "AbortError") {
      console.error("[obsidian-daily-notes] API request timed out after 180s");
    } else {
      console.error(`[obsidian-daily-notes] API request failed: ${e.message}`);
    }
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// ── Obsidian Writing ────────────────────────────────────────────────────────

export function formatTime(date: Date | null): string {
  const d = date || new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function formatDuration(minutes: number): string {
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `~${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins > 0 ? `~${hours}h ${mins}m` : `~${hours}h`;
}

export function formatDate(dateStr: string, format: string): string {
  // dateStr is "YYYY-MM-DD"
  const [y, m, d] = dateStr.split("-");
  switch (format) {
    case "DD-MM-YYYY":
      return `${d}-${m}-${y}`;
    case "MM-DD-YYYY":
      return `${m}-${d}-${y}`;
    default:
      return `${y}-${m}-${d}`;
  }
}

export function buildEntry(
  transcript: Transcript,
  summary: string | null,
  projectName: string,
  job: Job
): string {
  // Use transcript timestamps if available, fall back to job metadata
  const startTime = transcript.firstTimestamp || new Date(job.session_start);
  const endTime = transcript.lastTimestamp || new Date(job.session_end);
  const durationMin = transcript.durationMin || Math.round((endTime.getTime() - startTime.getTime()) / 60000);

  const time = formatTime(startTime);
  const duration = formatDuration(durationMin);
  const files = transcript.filesModified.length
    ? `\n\n**Files modified**: ${transcript.filesModified.join(", ")}`
    : "";

  let body: string;
  if (summary) {
    body = summary;
  } else {
    const firstUserMsg = transcript.userMessages[0] || "Unknown";
    const goalSnippet = firstUserMsg.length > 120 ? firstUserMsg.slice(0, 120) + "..." : firstUserMsg;

    body = `**Goal**: ${goalSnippet}

**What was achieved**:
- Session completed (${transcript.userMessages.length} user messages, ${transcript.toolResults.length} tool calls)

**What worked**:
- Nothing notable

**What went wrong**:
- Nothing notable

**What we can do better**:
- Nothing notable

**Outcome**: Session ended (LM Studio not available for detailed summary)

**Next steps**:
- None`;
  }

  return `### ${time} - ${projectName} (${duration})

${body}${files}

---
`;
}

export function writeToObsidian(entry: string, sessionDate: string, config: Config): string {
  const vaultPath = expandPath(config.vaultPath);
  const dailyNotesDir = join(vaultPath, config.dailyNotesFolder);

  if (!existsSync(vaultPath)) {
    throw new Error(`Vault path does not exist: ${vaultPath}`);
  }

  if (!existsSync(dailyNotesDir)) {
    mkdirSync(dailyNotesDir, { recursive: true });
  }

  const dateStr = formatDate(sessionDate, config.dateFormat);
  const notePath = join(dailyNotesDir, `${dateStr}.md`);
  const HEADING = "## Claude Code Sessions";

  const frontmatter = `---\ndate: ${dateStr}\n---\n\n`;

  if (!existsSync(notePath)) {
    writeFileSync(notePath, `${frontmatter}${HEADING}\n\n${entry}`, "utf8");
  } else {
    let content = readFileSync(notePath, "utf8");

    if (content.includes(HEADING)) {
      const headingIndex = content.indexOf(HEADING);
      const insertPos = headingIndex + HEADING.length;
      content = content.slice(0, insertPos) + "\n\n" + entry + content.slice(insertPos);
    } else {
      if (!content.endsWith("\n")) content += "\n";
      content += `\n${HEADING}\n\n${entry}`;
    }

    writeFileSync(notePath, content, "utf8");
  }

  return notePath;
}

// ── Public API ──────────────────────────────────────────────────────────────

const QUEUE_DIR = join(homedir(), ".local", "share", "claude-obsidian", "queue");
const FAILED_DIR = join(homedir(), ".local", "share", "claude-obsidian", "failed");
const MAX_RETRIES = 3;

export async function processJob(jobPath: string): Promise<void> {
  const job: Job = JSON.parse(readFileSync(jobPath, "utf8"));
  const jobId = basename(jobPath).replace(".job.json", "");

  console.log(`[obsidian-daily-notes] Processing job ${jobId}`);

  const config = loadConfig();
  const projectName = basename(job.cwd || "unknown-project");

  // Parse transcript
  const transcript = parseTranscript(job.transcript_path);
  if (!transcript) {
    console.log(`[obsidian-daily-notes] Job ${jobId}: empty/missing transcript, cleaning up`);
    cleanup(jobPath, job.transcript_path);
    return;
  }

  // Call LM Studio with retries
  let summary: string | null = null;
  let lastError: string | null = null;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    console.log(`[obsidian-daily-notes] Job ${jobId}: LM Studio attempt ${attempt}/${MAX_RETRIES}`);

    const transcriptText = buildTranscriptText(transcript);
    summary = await callLMStudio(transcriptText);

    if (summary) break;

    lastError = `Attempt ${attempt} failed`;

    if (attempt < MAX_RETRIES) {
      // Wait before retrying: 10s, 30s
      const delay = attempt * 10_000 + 10_000;
      console.log(`[obsidian-daily-notes] Job ${jobId}: retrying in ${delay / 1000}s`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }

  // Write to Obsidian (with summary or fallback template)
  const entry = buildEntry(transcript, summary, projectName, job);

  try {
    const notePath = writeToObsidian(entry, job.session_date, config);
    console.log(`[obsidian-daily-notes] Job ${jobId}: logged to ${notePath}`);
  } catch (e: any) {
    console.error(`[obsidian-daily-notes] Job ${jobId}: failed to write to Obsidian: ${e.message}`);
    moveToFailed(jobPath, job.transcript_path);
    return;
  }

  // If summary failed, move to failed for record-keeping but entry was still written
  if (!summary) {
    console.log(`[obsidian-daily-notes] Job ${jobId}: wrote fallback template (LM Studio unavailable)`);
    moveToFailed(jobPath, job.transcript_path);
    return;
  }

  // Success: clean up
  cleanup(jobPath, job.transcript_path);
  console.log(`[obsidian-daily-notes] Job ${jobId}: done`);
}

function cleanup(jobPath: string, transcriptPath: string): void {
  try { unlinkSync(jobPath); } catch {}
  try { unlinkSync(transcriptPath); } catch {}
}

function moveToFailed(jobPath: string, transcriptPath: string): void {
  mkdirSync(FAILED_DIR, { recursive: true });
  const jobName = basename(jobPath);
  const transcriptName = basename(transcriptPath);

  try { renameSync(jobPath, join(FAILED_DIR, jobName)); } catch {}
  try { renameSync(transcriptPath, join(FAILED_DIR, transcriptName)); } catch {}
}
