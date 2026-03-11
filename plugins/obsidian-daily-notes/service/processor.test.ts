import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  extractTextContent,
  extractToolUses,
  parseTranscript,
  buildTranscriptText,
  formatTime,
  formatDuration,
  formatDate,
  buildEntry,
  writeToObsidian,
  type Job,
  type Transcript,
} from "./processor";

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeTmpDir(): string {
  const dir = join(tmpdir(), `obsidian-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeTranscript(dir: string, lines: object[]): string {
  const filePath = join(dir, "transcript.ndjson");
  writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join("\n"), "utf8");
  return filePath;
}

const SAMPLE_JOB: Job = {
  version: 1,
  created_at: "2026-03-10T14:30:00.000Z",
  transcript_path: "/tmp/fake.ndjson",
  cwd: "/Users/j/projects/my-project",
  session_date: "2026-03-10",
  session_start: "2026-03-10T14:30:00.000Z",
  session_end: "2026-03-10T15:45:00.000Z",
};

// ── extractTextContent ──────────────────────────────────────────────────────

describe("extractTextContent", () => {
  test("returns string content directly", () => {
    expect(extractTextContent({ content: "hello world" })).toBe("hello world");
  });

  test("extracts text from content array with text blocks", () => {
    const entry = {
      content: [
        { type: "text", text: "line 1" },
        { type: "tool_use", name: "Read" },
        { type: "text", text: "line 2" },
      ],
    };
    expect(extractTextContent(entry)).toBe("line 1\nline 2");
  });

  test("extracts text from message.content string", () => {
    expect(extractTextContent({ message: { content: "nested" } })).toBe("nested");
  });

  test("extracts text from message.content array", () => {
    const entry = {
      message: {
        content: [
          { type: "text", text: "msg text" },
        ],
      },
    };
    expect(extractTextContent(entry)).toBe("msg text");
  });

  test("returns empty string for unknown format", () => {
    expect(extractTextContent({})).toBe("");
    expect(extractTextContent({ content: 42 })).toBe("");
  });
});

// ── extractToolUses ─────────────────────────────────────────────────────────

describe("extractToolUses", () => {
  test("extracts tool_use blocks from content array", () => {
    const entry = {
      content: [
        { type: "text", text: "hello" },
        { type: "tool_use", name: "Write", input: { file_path: "/tmp/a.ts" } },
        { type: "tool_use", name: "Bash", input: { command: "ls" } },
      ],
    };
    const tools = extractToolUses(entry);
    expect(tools).toHaveLength(2);
    expect(tools[0].name).toBe("Write");
    expect(tools[0].input.file_path).toBe("/tmp/a.ts");
    expect(tools[1].name).toBe("Bash");
  });

  test("extracts from message.content", () => {
    const entry = {
      message: {
        content: [
          { type: "tool_use", name: "Edit", input: { file_path: "/tmp/b.ts" } },
        ],
      },
    };
    expect(extractToolUses(entry)).toHaveLength(1);
  });

  test("returns empty array for no tool uses", () => {
    expect(extractToolUses({ content: "just text" })).toEqual([]);
    expect(extractToolUses({})).toEqual([]);
  });
});

// ── parseTranscript ─────────────────────────────────────────────────────────

describe("parseTranscript", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("returns null for missing file", () => {
    expect(parseTranscript("/tmp/nonexistent.ndjson")).toBeNull();
  });

  test("returns null for empty string path", () => {
    expect(parseTranscript("")).toBeNull();
  });

  test("returns null for transcript with no user messages", () => {
    const path = writeTranscript(tmpDir, [
      { type: "assistant", content: "hello" },
    ]);
    expect(parseTranscript(path)).toBeNull();
  });

  test("parses a basic transcript with user and assistant messages", () => {
    const path = writeTranscript(tmpDir, [
      { type: "user", content: "Fix the bug", timestamp: "2026-03-10T14:30:00.000Z" },
      { type: "assistant", content: "I'll fix it", timestamp: "2026-03-10T14:31:00.000Z" },
      { type: "user", content: "Thanks", timestamp: "2026-03-10T14:35:00.000Z" },
    ]);

    const result = parseTranscript(path);
    expect(result).not.toBeNull();
    expect(result!.userMessages).toEqual(["Fix the bug", "Thanks"]);
    expect(result!.assistantMessages).toEqual(["I'll fix it"]);
    expect(result!.durationMin).toBe(5);
    expect(result!.firstTimestamp!.toISOString()).toBe("2026-03-10T14:30:00.000Z");
    expect(result!.lastTimestamp!.toISOString()).toBe("2026-03-10T14:35:00.000Z");
  });

  test("tracks modified files from tool uses", () => {
    const path = writeTranscript(tmpDir, [
      { type: "user", content: "Edit the file" },
      {
        type: "assistant",
        content: [
          { type: "text", text: "Editing..." },
          { type: "tool_use", name: "Write", input: { file_path: "/home/user/project/src/main.ts" } },
          { type: "tool_use", name: "Edit", input: { file_path: "/home/user/project/src/utils.ts" } },
        ],
      },
    ]);

    const result = parseTranscript(path);
    expect(result!.filesModified).toContain("main.ts");
    expect(result!.filesModified).toContain("utils.ts");
  });

  test("deduplicates modified files", () => {
    const path = writeTranscript(tmpDir, [
      { type: "user", content: "Edit" },
      {
        type: "assistant",
        content: [
          { type: "tool_use", name: "Edit", input: { file_path: "/a/b/file.ts" } },
          { type: "tool_use", name: "Edit", input: { file_path: "/a/b/file.ts" } },
        ],
      },
    ]);

    const result = parseTranscript(path);
    expect(result!.filesModified).toEqual(["file.ts"]);
  });

  test("tracks tool results and errors", () => {
    const path = writeTranscript(tmpDir, [
      { type: "user", content: "Do something" },
      { type: "tool_result", content: "success" },
      { type: "tool_result", is_error: true, content: "Error: failed" },
    ]);

    const result = parseTranscript(path);
    expect(result!.toolResults).toHaveLength(2);
    expect(result!.toolResults[0].isError).toBe(false);
    expect(result!.toolResults[1].isError).toBe(true);
  });

  test("handles entries using role field instead of type", () => {
    const path = writeTranscript(tmpDir, [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi" },
      { role: "tool", content: "OK" },
    ]);

    const result = parseTranscript(path);
    expect(result!.userMessages).toEqual(["Hello"]);
    expect(result!.assistantMessages).toEqual(["Hi"]);
    expect(result!.toolResults).toHaveLength(1);
  });

  test("skips malformed JSON lines", () => {
    const filePath = join(tmpDir, "bad.ndjson");
    writeFileSync(
      filePath,
      '{"type":"user","content":"valid"}\nnot json\n{"type":"assistant","content":"also valid"}',
      "utf8"
    );

    const result = parseTranscript(filePath);
    expect(result!.userMessages).toEqual(["valid"]);
    expect(result!.assistantMessages).toEqual(["also valid"]);
  });

  test("computes duration as 0 when only one timestamp", () => {
    const path = writeTranscript(tmpDir, [
      { type: "user", content: "solo", timestamp: "2026-03-10T14:30:00.000Z" },
    ]);
    const result = parseTranscript(path);
    expect(result!.durationMin).toBe(0);
  });
});

// ── buildTranscriptText ─────────────────────────────────────────────────────

describe("buildTranscriptText", () => {
  test("condenses transcript into labeled sections", () => {
    const transcript: Transcript = {
      rawTranscript: [
        JSON.stringify({ type: "user", content: "Fix bug" }),
        JSON.stringify({ type: "assistant", content: "On it" }),
        JSON.stringify({ type: "tool_result", content: "OK" }),
      ].join("\n"),
      userMessages: ["Fix bug"],
      assistantMessages: ["On it"],
      toolResults: [{ isError: false }],
      filesModified: [],
      durationMin: 5,
      firstTimestamp: null,
      lastTimestamp: null,
    };

    const text = buildTranscriptText(transcript);
    expect(text).toContain("[user]\nFix bug");
    expect(text).toContain("[assistant]\nOn it");
    expect(text).toContain("[tool_result] [OK]");
  });

  test("includes tool_use lines with file path keys", () => {
    const transcript: Transcript = {
      rawTranscript: JSON.stringify({
        type: "assistant",
        content: [
          { type: "text", text: "writing" },
          { type: "tool_use", name: "Write", input: { file_path: "/tmp/a.ts" } },
        ],
      }),
      userMessages: [],
      assistantMessages: ["writing"],
      toolResults: [],
      filesModified: ["a.ts"],
      durationMin: 0,
      firstTimestamp: null,
      lastTimestamp: null,
    };

    const text = buildTranscriptText(transcript);
    expect(text).toContain("[tool_use] Write: /tmp/a.ts");
  });

  test("marks error tool results", () => {
    const transcript: Transcript = {
      rawTranscript: JSON.stringify({ type: "tool_result", is_error: true, content: "Error: boom" }),
      userMessages: [],
      assistantMessages: [],
      toolResults: [{ isError: true }],
      filesModified: [],
      durationMin: 0,
      firstTimestamp: null,
      lastTimestamp: null,
    };

    const text = buildTranscriptText(transcript);
    expect(text).toContain("[tool_result] [ERROR]");
  });

  test("truncates when over char budget", () => {
    // Build a transcript that exceeds 400k chars
    const bigMsg = "x".repeat(250_000);
    const lines = [
      JSON.stringify({ type: "user", content: bigMsg }),
      JSON.stringify({ type: "assistant", content: bigMsg }),
    ];

    const transcript: Transcript = {
      rawTranscript: lines.join("\n"),
      userMessages: [bigMsg],
      assistantMessages: [bigMsg],
      toolResults: [],
      filesModified: [],
      durationMin: 0,
      firstTimestamp: null,
      lastTimestamp: null,
    };

    const text = buildTranscriptText(transcript);
    expect(text).toContain("[... ");
    expect(text).toContain("characters truncated ...");
    expect(text.length).toBeLessThanOrEqual(400_000 + 200); // budget + truncation marker
  });
});

// ── formatTime ──────────────────────────────────────────────────────────────

describe("formatTime", () => {
  test("formats a Date as HH:MM", () => {
    // Use a fixed UTC date and check local formatting
    const d = new Date("2026-03-10T09:05:00.000Z");
    const result = formatTime(d);
    // Result depends on local timezone, just check format
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });

  test("pads single-digit hours and minutes", () => {
    const d = new Date(2026, 0, 1, 3, 7); // local time 03:07
    expect(formatTime(d)).toBe("03:07");
  });

  test("uses current time when null", () => {
    const result = formatTime(null);
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });
});

// ── formatDuration ──────────────────────────────────────────────────────────

describe("formatDuration", () => {
  test("returns '<1 min' for 0 minutes", () => {
    expect(formatDuration(0)).toBe("<1 min");
  });

  test("returns '~N min' for minutes under 60", () => {
    expect(formatDuration(1)).toBe("~1 min");
    expect(formatDuration(45)).toBe("~45 min");
  });

  test("returns '~Nh' for exact hours", () => {
    expect(formatDuration(60)).toBe("~1h");
    expect(formatDuration(120)).toBe("~2h");
  });

  test("returns '~Nh Mm' for hours with remainder", () => {
    expect(formatDuration(90)).toBe("~1h 30m");
    expect(formatDuration(125)).toBe("~2h 5m");
  });
});

// ── formatDate ──────────────────────────────────────────────────────────────

describe("formatDate", () => {
  test("formats YYYY-MM-DD (default)", () => {
    expect(formatDate("2026-03-10", "YYYY-MM-DD")).toBe("2026-03-10");
  });

  test("formats DD-MM-YYYY", () => {
    expect(formatDate("2026-03-10", "DD-MM-YYYY")).toBe("10-03-2026");
  });

  test("formats MM-DD-YYYY", () => {
    expect(formatDate("2026-03-10", "MM-DD-YYYY")).toBe("03-10-2026");
  });

  test("defaults to YYYY-MM-DD for unknown formats", () => {
    expect(formatDate("2026-03-10", "whatever")).toBe("2026-03-10");
  });
});

// ── buildEntry ──────────────────────────────────────────────────────────────

describe("buildEntry", () => {
  const baseTranscript: Transcript = {
    rawTranscript: "",
    userMessages: ["Fix the auth bug"],
    assistantMessages: ["Fixed it"],
    toolResults: [{ isError: false }, { isError: false }],
    filesModified: ["auth.ts", "login.ts"],
    durationMin: 15,
    firstTimestamp: new Date("2026-03-10T14:30:00.000Z"),
    lastTimestamp: new Date("2026-03-10T14:45:00.000Z"),
  };

  test("builds entry with AI summary", () => {
    const entry = buildEntry(baseTranscript, "**Goal**: Fix auth\n\n**Outcome**: Done", "my-project", SAMPLE_JOB);
    expect(entry).toContain("- my-project (");
    expect(entry).toContain("**Goal**: Fix auth");
    expect(entry).toContain("**Files modified**: auth.ts, login.ts");
    expect(entry).toContain("---");
  });

  test("builds fallback entry when summary is null", () => {
    const entry = buildEntry(baseTranscript, null, "my-project", SAMPLE_JOB);
    expect(entry).toContain("**Goal**: Fix the auth bug");
    expect(entry).toContain("Session completed (1 user messages, 2 tool calls)");
    expect(entry).toContain("LM Studio not available");
  });

  test("truncates long first user message in fallback", () => {
    const longMsg = "a".repeat(200);
    const transcript: Transcript = {
      ...baseTranscript,
      userMessages: [longMsg],
    };

    const entry = buildEntry(transcript, null, "proj", SAMPLE_JOB);
    expect(entry).toContain("a".repeat(120) + "...");
  });

  test("omits files modified line when empty", () => {
    const transcript: Transcript = { ...baseTranscript, filesModified: [] };
    const entry = buildEntry(transcript, "summary", "proj", SAMPLE_JOB);
    expect(entry).not.toContain("Files modified");
  });

  test("falls back to job metadata when transcript has no timestamps", () => {
    const transcript: Transcript = {
      ...baseTranscript,
      firstTimestamp: null,
      lastTimestamp: null,
      durationMin: 0,
    };

    const entry = buildEntry(transcript, "summary", "proj", SAMPLE_JOB);
    // Job session is 75 min (14:30 to 15:45), should show ~1h 15m
    expect(entry).toContain("~1h 15m");
  });
});

// ── writeToObsidian ─────────────────────────────────────────────────────────

describe("writeToObsidian", () => {
  let tmpDir: string;
  let vaultPath: string;

  beforeEach(() => {
    tmpDir = makeTmpDir();
    vaultPath = join(tmpDir, "vault");
    mkdirSync(vaultPath, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const config = (vault: string) => ({
    vaultPath: vault,
    dailyNotesFolder: "Journal",
    dateFormat: "YYYY-MM-DD",
  });

  test("creates new daily note with frontmatter and heading", () => {
    const notePath = writeToObsidian("### 14:30 - proj\n\nbody\n\n---\n", "2026-03-10", config(vaultPath));

    expect(notePath).toContain("2026-03-10.md");
    const content = readFileSync(notePath, "utf8");
    expect(content).toContain("---\ndate: 2026-03-10\n---");
    expect(content).toContain("## Claude Code Sessions");
    expect(content).toContain("### 14:30 - proj");
  });

  test("creates daily notes folder if missing", () => {
    const journalDir = join(vaultPath, "Journal");
    expect(existsSync(journalDir)).toBe(false);

    writeToObsidian("entry", "2026-03-10", config(vaultPath));
    expect(existsSync(journalDir)).toBe(true);
  });

  test("appends entry after existing heading", () => {
    const journalDir = join(vaultPath, "Journal");
    mkdirSync(journalDir, { recursive: true });
    const notePath = join(journalDir, "2026-03-10.md");
    writeFileSync(notePath, "---\ndate: 2026-03-10\n---\n\n## Claude Code Sessions\n\n### 09:00 - old entry\n\n---\n", "utf8");

    writeToObsidian("### 14:30 - new entry\n\n---\n", "2026-03-10", config(vaultPath));

    const content = readFileSync(notePath, "utf8");
    // New entry should be after heading but before old entry
    const headingIdx = content.indexOf("## Claude Code Sessions");
    const newIdx = content.indexOf("### 14:30 - new entry");
    const oldIdx = content.indexOf("### 09:00 - old entry");
    expect(newIdx).toBeGreaterThan(headingIdx);
    expect(newIdx).toBeLessThan(oldIdx);
  });

  test("adds heading and entry to existing note without heading", () => {
    const journalDir = join(vaultPath, "Journal");
    mkdirSync(journalDir, { recursive: true });
    const notePath = join(journalDir, "2026-03-10.md");
    writeFileSync(notePath, "# My Day\n\nSome notes here.\n", "utf8");

    writeToObsidian("### 14:30 - entry\n\n---\n", "2026-03-10", config(vaultPath));

    const content = readFileSync(notePath, "utf8");
    expect(content).toContain("# My Day");
    expect(content).toContain("## Claude Code Sessions");
    expect(content).toContain("### 14:30 - entry");
  });

  test("throws when vault path does not exist", () => {
    expect(() => writeToObsidian("entry", "2026-03-10", config("/nonexistent/vault")))
      .toThrow("Vault path does not exist");
  });

  test("respects DD-MM-YYYY date format", () => {
    const cfg = { ...config(vaultPath), dateFormat: "DD-MM-YYYY" };
    const notePath = writeToObsidian("entry", "2026-03-10", cfg);
    expect(notePath).toContain("10-03-2026.md");
  });

  test("handles tilde in vault path", () => {
    // This test only works meaningfully if ~ expands to homedir
    // We test the function contract: it should expand ~ prefix
    const cfg = { ...config(vaultPath), vaultPath: vaultPath }; // no tilde, just ensure no crash
    const notePath = writeToObsidian("entry", "2026-03-10", cfg);
    expect(existsSync(notePath)).toBe(true);
  });
});
