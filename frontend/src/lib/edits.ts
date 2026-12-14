/**
 * Extracts file edits from an assistant reply. The backend instructs models to put the full new
 * content of each changed file in a fenced block whose info string contains `path=...`.
 */
export type ProposedEdit = { path: string; language: string; content: string; complete: boolean };

const OPEN = /^(`{3,}|~{3,})([^\n`]*)$/;

export function parseEdits(text: string): ProposedEdit[] {
  const lines = text.split("\n");
  const edits: ProposedEdit[] = [];
  let i = 0;
  while (i < lines.length) {
    const m = lines[i].trimEnd().match(OPEN);
    if (!m) {
      i++;
      continue;
    }
    const fence = m[1];
    const info = m[2].trim();
    const pathMatch = info.match(/(?:^|\s)(?:path|file)=["']?([^"'\s]+)["']?/);
    const language = info.split(/\s+/)[0]?.includes("=") ? "" : info.split(/\s+/)[0] ?? "";
    const body: string[] = [];
    let j = i + 1;
    let closed = false;
    for (; j < lines.length; j++) {
      const t = lines[j].trimEnd();
      if (t.startsWith(fence[0].repeat(fence.length)) && t.replace(/[`~]/g, "") === "" && t.length >= fence.length) {
        closed = true;
        break;
      }
      body.push(lines[j]);
    }
    if (pathMatch) {
      const path = pathMatch[1].replace(/^\.?\//, "");
      const content = body.join("\n") + (closed ? "\n" : "");
      const existing = edits.findIndex((e) => e.path === path);
      const edit = { path, language, content, complete: closed };
      if (existing >= 0) edits[existing] = edit;
      else edits.push(edit);
    }
    i = closed ? j + 1 : j;
  }
  return edits;
}

/** Counts added / removed lines with a simple LCS over lines (enough for a summary badge). */
export function diffStats(before: string, after: string): { added: number; removed: number } {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 4_000_000) {
    return { added: Math.max(0, b.length - a.length), removed: Math.max(0, a.length - b.length) };
  }
  const prev = new Array(b.length + 1).fill(0);
  const cur = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  const common = prev[b.length];
  return { added: b.length - common, removed: a.length - common };
}

export type Segment =
  | { type: "md"; text: string }
  | { type: "code"; language: string; path: string | null; content: string; complete: boolean };

/** Splits a reply into markdown text and fenced code blocks (with optional path=). */
export function splitSegments(text: string): Segment[] {
  const lines = text.split("\n");
  const out: Segment[] = [];
  let md: string[] = [];
  const flush = () => {
    if (md.join("\n").trim()) out.push({ type: "md", text: md.join("\n") });
    md = [];
  };
  let i = 0;
  while (i < lines.length) {
    const m = lines[i].trimEnd().match(OPEN);
    if (!m) {
      md.push(lines[i]);
      i++;
      continue;
    }
    flush();
    const fence = m[1];
    const info = m[2].trim();
    const pathMatch = info.match(/(?:^|\s)(?:path|file)=["']?([^"'\s]+)["']?/);
    const first = info.split(/\s+/)[0] ?? "";
    const language = first.includes("=") ? "" : first;
    const body: string[] = [];
    let j = i + 1;
    let closed = false;
    for (; j < lines.length; j++) {
      const t = lines[j].trimEnd();
      if (t.length >= fence.length && t.replace(/[`~]/g, "") === "" && t[0] === fence[0]) {
        closed = true;
        break;
      }
      body.push(lines[j]);
    }
    out.push({
      type: "code",
      language,
      path: pathMatch ? pathMatch[1].replace(/^\.?\//, "") : null,
      content: body.join("\n") + (closed && pathMatch ? "\n" : ""),
      complete: closed,
    });
    i = closed ? j + 1 : j;
  }
  flush();
  return out;
}
