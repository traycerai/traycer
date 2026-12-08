import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const html = readFileSync(
  resolve(import.meta.dirname, "../src/web/public/start-failure.html"),
  "utf8",
);
const { androidWebView }: { androidWebView: number } = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../platform-floor.json"), "utf8"),
);

const UPDATE_LINE =
  "Update Chrome and Android System WebView from Google Play, then open Traycer again.";
const COULD_NOT_START_LINE =
  "Traycer couldn't start. Close it and open it again.";

function androidWebViewAgent(chromeMajor: number): string {
  return `Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/${chromeMajor}.0.6045.163 Mobile Safari/537.36`;
}

const IOS_WKWEBVIEW_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

function openPage(userAgent: string): Document {
  return new JSDOM(html, {
    runScripts: "dangerously",
    resources: { userAgent },
  }).window.document;
}

function expectOnlyMessage(document: Document, message: string): void {
  expect(document.getElementById("message")?.textContent).toBe(message);
  const visible = document.body.cloneNode(true) as HTMLElement;
  visible.querySelectorAll("script").forEach((script) => script.remove());
  expect(visible.textContent.replace(/\s+/g, " ").trim()).toBe(message);
}

describe("the start-failure page", () => {
  it("asks for a WebView update below the floor", () => {
    expectOnlyMessage(
      openPage(androidWebViewAgent(androidWebView - 1)),
      UPDATE_LINE,
    );
  });

  it("says Traycer couldn't start at the floor", () => {
    expectOnlyMessage(
      openPage(androidWebViewAgent(androidWebView)),
      COULD_NOT_START_LINE,
    );
  });

  it("says Traycer couldn't start on iOS, which has no Chrome version", () => {
    expectOnlyMessage(openPage(IOS_WKWEBVIEW_AGENT), COULD_NOT_START_LINE);
  });
});
