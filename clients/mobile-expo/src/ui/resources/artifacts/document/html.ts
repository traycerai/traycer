import type { JsonContent } from "@traycer/protocol/common/registry";
import { attribute, mentionLabel, nodeText, numberAttribute } from "./node";

const TAGS: Readonly<Record<string, string>> = {
  bold: "b",
  italic: "i",
  strike: "s",
  underline: "u",
  code: "code",
};

const STYLE = `body{font:11pt/1.45 -apple-system,Helvetica,sans-serif;color:#111}
h1{font-size:22pt}h2{font-size:17pt}h3{font-size:14pt}h4,h5,h6{font-size:12pt}
pre{font:9pt/1.4 Menlo,monospace;background:#f3f4f6;padding:8pt;white-space:pre-wrap}
code{font-family:Menlo,monospace;font-size:9.5pt;background:#f3f4f6}
blockquote{margin-left:0;padding-left:10pt;border-left:2pt solid #d1d5db;color:#4b5563}
table{border-collapse:collapse;width:100%}td,th{border:.5pt solid #d1d5db;padding:4pt;text-align:left;vertical-align:top}
th{background:#f3f4f6}hr{border:0;border-top:.5pt solid #d1d5db}ul.tasks{list-style:none;padding-left:4pt}a{color:#2563eb}`;

function escaped(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inline(node: JsonContent): string {
  if (node.type === "hardBreak") return "<br>";
  let html = escaped(
    node.type === "mention" ? mentionLabel(node) : (node.text ?? ""),
  );
  for (const { type, attrs } of node.marks ?? []) {
    const tag = TAGS[type];
    if (tag !== undefined) html = `<${tag}>${html}</${tag}>`;
    else if (type === "link" && typeof attrs?.href === "string")
      html = `<a href="${escaped(attrs.href)}">${html}</a>`;
  }
  return html;
}

function within(tag: string, node: JsonContent): string {
  return `<${tag}>${all(node.content)}</${tag}>`;
}

function source(label: string, code: string): string {
  return `<p><b>${label}</b></p><pre>${escaped(code)}</pre>`;
}

function block(node: JsonContent): string {
  switch (node.type) {
    case "paragraph":
      return within("p", node);
    case "heading":
      return within(`h${numberAttribute(node, "level") ?? 1}`, node);
    case "bulletList":
      return within("ul", node);
    case "orderedList":
      return `<ol start="${numberAttribute(node, "start") ?? 1}">${all(node.content)}</ol>`;
    case "taskList":
      return `<ul class="tasks">${all(node.content)}</ul>`;
    case "listItem":
      return within("li", node);
    case "taskItem":
      return `<li>${node.attrs?.checked === true ? "☑" : "☐"} ${all(node.content).replace(/^<p>/, "").replace("</p>", "")}</li>`;
    case "blockquote":
      return within("blockquote", node);
    case "codeBlock":
      return `<pre>${escaped(nodeText(node))}</pre>`;
    case "mermaidBlock":
      return source("Mermaid source", attribute(node, "code"));
    case "uiPreviewBlock":
      return source("UI preview source", attribute(node, "htmlContent"));
    case "horizontalRule":
      return "<hr>";
    case "table":
      return within("table", node);
    case "tableRow":
      return within("tr", node);
    case "tableHeader":
      return within("th", node);
    case "tableCell":
      return within("td", node);
    case "image":
      return `<p>${escaped(attribute(node, "alt"))}</p>`;
    case "text":
    case "hardBreak":
    case "mention":
      return inline(node);
    default:
      return all(node.content);
  }
}

function all(nodes: readonly JsonContent[] | undefined): string {
  return (nodes ?? []).map(block).join("");
}

/** A document as a page to print. Code is source text, as in the web export. */
export function documentHtml(nodes: readonly JsonContent[]): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>${all(nodes)}</body></html>`;
}
