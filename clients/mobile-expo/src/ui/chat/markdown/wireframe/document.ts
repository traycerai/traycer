import { pageContentPolicy } from "@/lib/sandbox/mcp-csp";

/** What a preview says to the app. Its own scripts can say these things too. */
export type PreviewMessage =
  | { readonly type: "height"; readonly height: number }
  | { readonly type: "link"; readonly url: string };

export function previewMessage(text: string): PreviewMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !("type" in value))
    return null;
  if (value.type === "height" && "height" in value)
    return typeof value.height === "number" && Number.isFinite(value.height)
      ? { type: "height", height: value.height }
      : null;
  if (value.type === "link" && "url" in value)
    return typeof value.url === "string" && /^https?:\/\//i.test(value.url)
      ? { type: "link", url: value.url.slice(0, 8192) }
      : null;
  return null;
}

const INSIDE = `(() => {
  const say = (message) => parent.postMessage(message, "*");
  const measure = () => say({ type: "height", height: Math.ceil(
    Math.max(document.documentElement.getBoundingClientRect().height, document.body?.scrollHeight ?? 0)) });
  addEventListener("load", measure);
  addEventListener("DOMContentLoaded", () => { measure(); new ResizeObserver(measure).observe(document.documentElement); });
  addEventListener("click", (event) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link || !/^https?:/i.test(link.href)) return;
    event.preventDefault();
    say({ type: "link", url: link.href });
  }, true);
})()`;

const OUTSIDE = `addEventListener("message", (event) =>
  window.ReactNativeWebView.postMessage(JSON.stringify(event.data)));`;

function attribute(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/**
 * The page around someone else's HTML. It stands in a sandboxed frame with no
 * origin of its own, reaches the web over https only, and cannot open windows
 * or dialogs.
 */
export function previewPage(html: string): string {
  const policy = pageContentPolicy("https-only");
  const inner =
    `<!doctype html><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${attribute(policy)}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<style>:root{color-scheme:light}html{background:#fff}</style>` +
    `<script>${INSIDE}</script>${html}`;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}` +
    `iframe{display:block;border:0;width:100%;height:100%}</style>` +
    `<script>${OUTSIDE}</script></head><body>` +
    `<iframe sandbox="allow-scripts allow-forms" srcdoc="${attribute(inner)}"></iframe>` +
    `</body></html>`
  );
}
