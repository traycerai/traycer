type Block =
  | { kind: "paragraph" | "quote"; text: string }
  | { kind: "heading"; text: string; depth: number }
  | { kind: "item"; text: string; prefix: string; indent: number }
  | { kind: "code"; text: string; language: string }
  | { kind: "rule" }
  | { kind: "table"; rows: string[][] };

function cells(line: string) {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());
}

// An open fence at the end of a streaming reply is already a code block.
export function blocks(text: string): Block[] {
  const lines = text.split(/\r?\n/);
  const result: Block[] = [];
  let pending: string[] = [];
  function flush() {
    if (pending.length)
      result.push({ kind: "paragraph", text: pending.join("\n") });
    pending = [];
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/.exec(line);
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const item = /^(\s*)([-+*]|\d+[.)])\s+(.+)$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++i < lines.length) {
        const trimmed = lines[i].trim();
        if (
          trimmed.startsWith(fence[1]) &&
          trimmed === fence[1][0].repeat(trimmed.length)
        )
          break;
        code.push(lines[i]);
      }
      result.push({
        kind: "code",
        text: code.join("\n"),
        language: fence[2].trim(),
      });
    } else if (
      line.includes("|") &&
      lines[i + 1]?.includes("|") &&
      cells(lines[i + 1]).every((cell) => /^:?-+:?$/.test(cell))
    ) {
      flush();
      const rows = [cells(line)];
      i++;
      while (lines[i + 1]?.includes("|")) rows.push(cells(lines[++i]));
      result.push({ kind: "table", rows });
    } else if (heading) {
      flush();
      result.push({
        kind: "heading",
        text: heading[2],
        depth: heading[1].length,
      });
    } else if (item) {
      flush();
      const check = /^\[([xX ])\]\s+/.exec(item[3]);
      const prefix = check
        ? check[1] === " "
          ? "☐"
          : "☑"
        : item[2].length > 1
          ? item[2]
          : "•";
      result.push({
        kind: "item",
        text: item[3].slice(check?.[0].length ?? 0),
        prefix,
        indent: Math.min(4, Math.floor(item[1].length / 2)),
      });
    } else if (line.startsWith(">")) {
      flush();
      const quote = [line.slice(1).trimStart()];
      while (lines[i + 1]?.startsWith(">"))
        quote.push(lines[++i].slice(1).trimStart());
      result.push({ kind: "quote", text: quote.join("\n") });
    } else if (/^(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      result.push({ kind: "rule" });
    } else if (!line.trim()) flush();
    else pending.push(line);
  }
  flush();
  return result;
}

type Run =
  | { kind: "text" | "bold" | "italic" | "strike" | "code"; text: string }
  | { kind: "link"; text: string; url: string };

export function inline(text: string): Run[] {
  const runs: Run[] = [];
  const pattern =
    /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|~~([^~\n]+)~~|\[([^[\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>]+)/gi;
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > at)
      runs.push({ kind: "text", text: text.slice(at, m.index) });
    if (m[1]) runs.push({ kind: "code", text: m[1] });
    else if (m[2]) runs.push({ kind: "bold", text: m[2] });
    else if (m[3]) runs.push({ kind: "italic", text: m[3] });
    else if (m[4]) runs.push({ kind: "strike", text: m[4] });
    else runs.push({ kind: "link", text: m[5] || m[7], url: m[6] || m[7] });
    at = m.index + m[0].length;
  }
  if (at < text.length) runs.push({ kind: "text", text: text.slice(at) });
  return runs;
}
