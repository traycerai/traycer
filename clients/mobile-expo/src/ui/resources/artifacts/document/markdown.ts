import type { JsonContent } from "@traycer/protocol/common/registry";
import { attribute, mentionLabel, nodeText, numberAttribute } from "./node";

/** The marks whose signs wrap a run, outermost first. */
const SIGNS: readonly (readonly [string, string])[] = [
  ["bold", "**"],
  ["italic", "*"],
  ["strike", "~~"],
];

function escaped(text: string): string {
  return text.replace(/([\\`*_[\]])/g, "\\$1").replace(/<(?=[a-z/!])/gi, "\\<");
}

function codeSpan(text: string): string {
  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((run) => run.length),
  );
  const tick = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return tick + pad + text + pad + tick;
}

interface Run {
  readonly text: string;
  readonly marks: ReadonlySet<string>;
  readonly href: string | null;
}

function runsOf(nodes: readonly JsonContent[]): Run[] {
  const runs: Run[] = [];
  for (const node of nodes) {
    const link = node.marks?.find(({ type }) => type === "link")?.attrs?.href;
    const marks = new Set(
      node.marks
        ?.map(({ type }) => type)
        .filter((type) => type !== "threadAnchor" && type !== "link"),
    );
    const run: Run = {
      text:
        node.type === "hardBreak"
          ? "\n"
          : node.type === "mention"
            ? "@" + mentionLabel(node)
            : marks.has("code")
              ? codeSpan(node.text ?? "")
              : escaped(node.text ?? ""),
      marks,
      href: typeof link === "string" ? link : null,
    };
    runs.push(run);
  }
  return runs;
}

/**
 * Prose with its signs. A sign that stays on across runs is written once, and
 * never next to a space, where it would not count as a sign.
 */
function prose(nodes: readonly JsonContent[]): string {
  let out = "";
  let open: (readonly [string, string])[] = [];
  let href: string | null = null;
  const close = (from: number): void => {
    const space = /\s*$/.exec(out)?.[0] ?? "";
    out = out.slice(0, out.length - space.length);
    for (const [, sign] of open.slice(from).reverse()) out += sign;
    out += space;
    open = open.slice(0, from);
  };
  const unlink = (): void => {
    if (href === null) return;
    close(0);
    out += `](${/[\s()]/.test(href) ? `<${href}>` : href})`;
    href = null;
  };
  for (const run of runsOf(nodes)) {
    if (run.href !== href) {
      unlink();
      if (run.href !== null) {
        close(0);
        out += "[";
        href = run.href;
      }
    }
    const kept = open.findIndex(([mark]) => !run.marks.has(mark));
    if (kept !== -1) close(kept);
    const space = /^\s*/.exec(run.text)?.[0] ?? "";
    const words = run.text.slice(space.length);
    out += space;
    if (words === "") continue;
    for (const sign of SIGNS)
      if (run.marks.has(sign[0]) && !open.includes(sign)) {
        open.push(sign);
        out += sign[1];
      }
    out += run.marks.has("underline") ? `<u>${words}</u>` : words;
  }
  unlink();
  close(0);
  return out.replace(/\n/g, "  \n");
}

/** Keeps a paragraph that starts as a list or a heading would a paragraph. */
export function plainStart(text: string): string {
  return text.replace(/^(\d*)(#{1,6}\s|[-+>]\s|[.)]\s)/, "$1\\$2");
}

function indented(text: string, by: string): string {
  return text.replace(/\n(?=[^\n])/g, "\n" + by);
}

function fenced(language: string, text: string): string {
  const longest = Math.max(
    2,
    ...(text.match(/^`{3,}/gm) ?? []).map((run) => run.length),
  );
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

function tableOf(rows: readonly JsonContent[]): string {
  const lines = rows.map(
    ({ content }) =>
      "| " +
      (content ?? [])
        .map((cell) =>
          blocksOf(cell.content ?? [], "<br>")
            .replace(/\|/g, "\\|")
            .replace(/\s*\n/g, "<br>"),
        )
        .join(" | ") +
      " |",
  );
  const columns = rows[0]?.content?.length ?? 0;
  const [head, ...rest] = lines;
  return [head, "|" + " --- |".repeat(columns), ...rest].join("\n");
}

function blockOf(node: JsonContent): string {
  const children = node.content ?? [];
  switch (node.type) {
    case "paragraph":
      return plainStart(prose(children));
    case "heading":
      return (
        "#".repeat(numberAttribute(node, "level") ?? 1) + " " + prose(children)
      );
    case "bulletList":
    case "orderedList":
    case "taskList": {
      const first = numberAttribute(node, "start") ?? 1;
      return children
        .map((item, index) => {
          const sign =
            node.type === "orderedList" ? `${first + index}. ` : "- ";
          const box =
            node.type === "taskList"
              ? item.attrs?.checked === true
                ? "[x] "
                : "[ ] "
              : "";
          return (
            sign +
            box +
            indented(
              blocksOf(item.content ?? [], "\n"),
              " ".repeat(sign.length),
            )
          );
        })
        .join("\n");
    }
    case "blockquote":
      return blocksOf(children, "\n\n")
        .split("\n")
        .map((line) => (line === "" ? ">" : "> " + line))
        .join("\n");
    case "codeBlock":
      return fenced(attribute(node, "language"), nodeText(node));
    case "mermaidBlock":
      return fenced("mermaid", attribute(node, "code"));
    case "uiPreviewBlock":
      return fenced("wireframe", attribute(node, "htmlContent"));
    case "image":
      return `![${escaped(attribute(node, "alt"))}](${attribute(node, "src")})`;
    case "horizontalRule":
      return "---";
    case "table":
      return tableOf(children);
    default:
      return children.some(({ type }) => type === "text")
        ? prose(children)
        : blocksOf(children, "\n\n");
  }
}

function blocksOf(nodes: readonly JsonContent[], between: string): string {
  return nodes.map(blockOf).join(between);
}

/** A document as markdown, without its comments. */
export function documentMarkdown(nodes: readonly JsonContent[]): string {
  return blocksOf(nodes, "\n\n").trimEnd() + "\n";
}
