/** Pure text and parsing helpers shared by ChatView and its subcomponents. */

const PREVIEW_LINES = 6;
const RENDER_CAP = 4000;

export function isPlainAllow(decision: string): boolean {
  return decision === "not_applicable" || decision.startsWith("allow:");
}

export function preview(text: string): { head: string; rest: number } {
  const lines = text.split("\n");
  if (lines.length <= PREVIEW_LINES) return { head: text, rest: 0 };
  return { head: lines.slice(0, PREVIEW_LINES).join("\n"), rest: lines.length - PREVIEW_LINES };
}

export function capped(text: string): string {
  return text.length > RENDER_CAP ? `${text.slice(0, RENDER_CAP)}\n…[${text.length - RENDER_CAP} more chars]` : text;
}

export function boundedOutput(text: string): string {
  return text.length > 12_000 ? `${text.slice(0, 12_000)}\n…[truncated]` : text;
}

export function asString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function parseAttachedImage(text: string): { imageTag?: string; imagePath?: string; relativePath?: string; swarmTargets?: string; cleanText: string } {
  let remaining = text;
  let swarmTargets: string | undefined;
  const preSwarm = remaining.match(/^<velum-swarm-roster\s+targets="([^"]*)">[\s\S]*?<\/velum-swarm-roster>\s*/);
  if (preSwarm) {
    swarmTargets = preSwarm[1].trim() || "auto";
    remaining = remaining.slice(preSwarm[0].length);
  }
  const match = remaining.match(/^\[Attached image:\s*([^\s)]+)(?:\s*\((file:\/\/\/[^)]+)\))?\]\s*/);
  if (!match) {
    const postSwarm = remaining.match(/^<velum-swarm-roster\s+targets="([^"]*)">[\s\S]*?<\/velum-swarm-roster>\s*/);
    if (!swarmTargets && postSwarm) {
      swarmTargets = postSwarm[1].trim() || "auto";
      remaining = remaining.slice(postSwarm[0].length);
    }
    return { swarmTargets, cleanText: remaining.trim() || text };
  }
  const relativePath = match[1];
  const fileUrl = match[2];
  let cleanText = remaining.slice(match[0].length);
  const postSwarm = cleanText.match(/^<velum-swarm-roster\s+targets="([^"]*)">[\s\S]*?<\/velum-swarm-roster>\s*/);
  if (!swarmTargets && postSwarm) {
    swarmTargets = postSwarm[1].trim() || "auto";
    cleanText = cleanText.slice(postSwarm[0].length);
  }
  return {
    imageTag: match[0],
    relativePath,
    imagePath: fileUrl || relativePath,
    swarmTargets,
    cleanText: cleanText.trim() || "Please inspect and analyze this attached image.",
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A unified diff for structured edit and write tools (Claude Code & Bonsai). */
export function editDiff(name: string, input: Record<string, unknown>): string | null {
  if (name === "Edit" || name === "edit_file") {
    const before = name === "Edit" ? input.old_string : (input.old_text ?? input.Target);
    const after = name === "Edit" ? input.new_string : (input.new_text ?? input.Replacement);
    if (typeof before !== "string" || typeof after !== "string") return null;
    const lines = (text: string, mark: string) => (text === "" ? [] : text.split("\n").map((line) => mark + line));
    const removed = lines(before, "-"), added = lines(after, "+");
    return [`@@ -1,${removed.length} +1,${added.length} @@`, ...removed, ...added].join("\n");
  }
  if (name === "Write" || name === "write_file") {
    const content = input.content;
    if (typeof content !== "string" || !content) return null;
    const allLines = content.split("\n");
    const cap = 120;
    const shown = allLines.slice(0, cap).map((line) => `+${line}`);
    if (allLines.length > cap) {
      shown.push(`@@ … +${allLines.length - cap} more lines @@`);
    }
    return [`@@ -0,0 +1,${Math.min(allLines.length, cap)} @@`, ...shown].join("\n");
  }
  return null;
}

export function normalizeWorkspaceFile(rawPath: string, workspaceRoot: string): string {
  const trimmed = rawPath.trim().replace(/^file:\/\/\//i, "").split("#")[0];
  if (!workspaceRoot) return trimmed;
  const cleanRoot = workspaceRoot.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
  const cleanNorm = trimmed.replace(/\//g, "\\").toLowerCase();
  if (cleanNorm.startsWith(`${cleanRoot}\\`) || cleanNorm.startsWith(`${cleanRoot}/`)) {
    return trimmed.slice(workspaceRoot.replace(/[\\/]+$/, "").length + 1).replace(/\\/g, "/");
  }
  return trimmed.replace(/\\/g, "/");
}

export function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const lastBrace = trimmed.lastIndexOf("\n{");
    if (lastBrace !== -1) {
      try {
        const parsed = JSON.parse(trimmed.slice(lastBrace + 1));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {}
    }
  }
  return null;
}
