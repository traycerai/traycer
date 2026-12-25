import { appLoader } from "./loader.generated";

/** What the web view passes on from the app's frame. */
export type FrameEvent =
  | { readonly kind: "load" }
  | { readonly kind: "message"; readonly data: unknown };

export function frameEvent(text: string): FrameEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !("kind" in value))
    return null;
  if (value.kind === "load") return { kind: "load" };
  return value.kind === "message" && "data" in value
    ? { kind: "message", data: value.data }
    : null;
}

/** The script that hands the frame one message. */
export function deliver(message: unknown): string {
  return `deliver(${JSON.stringify(JSON.stringify(message))});true`;
}

function inScript(text: string): string {
  return JSON.stringify(text).replace(/</g, "\\u003c");
}

/**
 * The page around the app. The app stands in a frame with no origin of its
 * own, and only messages from that frame's window reach the phone.
 */
export function appPage(title: string, writesClipboard: boolean): string {
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">` +
    `<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}` +
    `iframe{display:block;border:0;width:100%;height:100%}</style></head><body><script>` +
    `const frame = document.createElement("iframe");
const say = (event) => window.ReactNativeWebView.postMessage(JSON.stringify(event));
addEventListener("message", (event) => {
  if (event.source === frame.contentWindow) say({ kind: "message", data: event.data });
});
window.deliver = (text) => frame.contentWindow?.postMessage(JSON.parse(text), "*");
frame.title = ${inScript(title)};
frame.setAttribute("sandbox", "allow-scripts allow-forms");
frame.allow = ${inScript(writesClipboard ? "clipboard-write *" : "")};
frame.referrerPolicy = "no-referrer";
frame.addEventListener("load", () => say({ kind: "load" }));
frame.srcdoc = ${inScript(appLoader)};
document.body.append(frame);` +
    `</script></body></html>`
  );
}

/**
 * Whether the web view may load an address: the page itself, or in a frame an
 * origin the app declared for its own frames.
 */
export function mayLoad(
  url: string,
  topFrame: boolean,
  frameDomains: readonly string[],
): boolean {
  if (url.startsWith("about:")) return true;
  if (topFrame) return false;
  const origin = /^https:\/\/([^/?#@]+)(?:[/?#]|$)/i.exec(url)?.[1];
  if (origin === undefined) return false;
  const host = origin.toLowerCase().replace(/:443$/, "");
  return frameDomains.some((domain) => {
    const allowed = domain.replace(/^https:\/\//, "").replace(/:443$/, "");
    return allowed.startsWith("*.")
      ? host.endsWith(allowed.slice(1))
      : host === allowed;
  });
}
