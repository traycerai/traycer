import { JSDOM, VirtualConsole } from "jsdom";
import { describe, expect, it } from "vitest";
import { buildDocument } from "../sandbox-document";

// Safari on a phone opens a long-pressed link by itself, outside the page's
// service worker, so the website's pages have no long-press menu on links. The
// app shells serve the same documents from their own addresses and keep theirs.

const RULE = "a[href]{-webkit-touch-callout:none}";

/** The styles of a composed page that has run its bootstrap at `url`. */
function stylesAt(url: string): string {
  const composed = buildDocument({
    html: "",
    csp: null,
    nonce: "n-1",
    theme: {
      appliesToRoot: false,
      colorScheme: "light",
      background: null,
      variables: [],
    },
    shortcuts: [],
    artifactPage: "found",
  });
  const { window } = new JSDOM(composed, {
    runScripts: "dangerously",
    url,
    virtualConsole: new VirtualConsole(),
  });
  const styles = Array.from(
    window.document.querySelectorAll("style"),
    (style) => style.textContent,
  ).join("");
  window.close();
  return styles;
}

describe("long-press on a link in a sandbox page", () => {
  it("opens no menu on a page the website serves", () => {
    expect(
      stylesAt("https://artifact-a1.traycerusercontent.com/m/m1/index.html"),
    ).toContain(RULE);
  });

  it.each([
    "http://localhost/sandbox/index.html",
    "traycer-artifact://artifact-a1--m1/site/index.html",
    "traycer-sandbox://sandbox/index.html",
  ])("is left as it was at %s", (url) => {
    expect(stylesAt(url)).not.toContain(RULE);
  });
});
