import { Lexer, type Token } from "marked";
type Block =
  | { kind: "paragraph" | "quote"; text: string }
  | { kind: "heading"; text: string; depth: number }
  | { kind: "item"; text: string; prefix: string; indent: number }
  | { kind: "code"; text: string; language: string }
  | { kind: "rule" }
  | { kind: "table"; rows: string[][] };

function cells(line: string) {
  const cells: string[] = [];
  let value = "";
  const source = line.trim().replace(/^\|/, "");
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "\\" && source[i + 1] === "|") {
      value += "|";
      i++;
    } else if (source[i] === "|") {
      cells.push(value.trim());
      value = "";
    } else value += source[i];
  }
  if (value || !source.endsWith("|")) cells.push(value.trim());
  return cells;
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

export type Run =
  | { kind: "text" | "code"; text: string }
  | { kind: "bold" | "italic" | "strike"; text: string; children?: Run[] }
  | { kind: "link"; text: string; url: string };

function format(tokens: readonly Token[], depth: number): Run[] {
  const runs: Run[] = [];
  function literal(text: string) {
    const last = runs.at(-1);
    if (last?.kind === "text") last.text += text;
    else runs.push({ kind: "text", text });
  }
  for (const token of tokens) {
    if (token.type === "codespan")
      runs.push({ kind: "code", text: token.text });
    else if (token.type === "br") literal("\n");
    else if (
      token.type === "strong" ||
      token.type === "em" ||
      token.type === "del"
    ) {
      const kind =
        token.type === "strong"
          ? "bold"
          : token.type === "em"
            ? "italic"
            : "strike";
      const nested =
        depth < 8 && token.tokens ? format(token.tokens, depth + 1) : [];
      if (nested.length === 1 && nested[0].kind === "text")
        runs.push({ kind, text: nested[0].text });
      else if (nested.length)
        runs.push({ kind, text: token.text, children: nested });
      else literal(token.text);
    } else if (
      token.type === "link" &&
      /^https?:\/\/[^\s]+$/i.test(token.href)
    ) {
      runs.push({ kind: "link", text: token.text, url: token.href });
    } else if (token.type === "text" || token.type === "escape")
      literal(token.text);
    else literal(token.raw);
  }
  return runs;
}

// Only translate tokens to native text. Never evaluate HTML or load remote
// images as a side effect of displaying an incoming message.
export function inline(text: string): Run[] {
  try {
    return format(Lexer.lexInline(text), 0);
  } catch {
    return [{ kind: "text", text }];
  }
}
