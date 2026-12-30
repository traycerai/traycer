import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { blockSiteStorage } from "@traycer-clients/shared/test-fixtures/blocked-site-storage";

describe("the website in a browser that blocks its site data", () => {
  it("says to allow site data, and offers nothing to press", async () => {
    document.body.innerHTML = new DOMParser().parseFromString(
      readFileSync(resolve(import.meta.dirname, "../src/index.html"), "utf8"),
      "text/html",
    ).body.innerHTML;
    // jsdom has no `reportError`.
    vi.stubGlobal("reportError", vi.fn());
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    onTestFinished(blockSiteStorage());

    // The entry exports nothing, so it is loaded by name, not imported.
    await vi.importActual("../src/main");
    expect(document.body.textContent).toContain(
      "Allow site data for this site",
    );
    await vi.dynamicImportSettled();
    expect(document.querySelector("a, button")).toBeNull();
  });
});
