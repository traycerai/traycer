import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/app", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});

describe("the web entry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it.each([
    ["/task/one/two", ["/app-assets/surface.js", "/app-assets/rows.js"]],
    ["/", []],
  ])("at %s asks beside the app for %j", async (pathname, asked) => {
    vi.stubGlobal("location", { pathname });
    vi.stubGlobal("reportError", vi.fn());
    document.body.innerHTML =
      '<template id="task-page-files"><link rel="modulepreload" href="/app-assets/surface.js"><link rel="modulepreload" href="/app-assets/rows.js"></template>';

    await vi.importActual("../src/main");

    const links = document.head.querySelectorAll('link[rel="modulepreload"]');
    expect([...links].map((link) => link.getAttribute("href"))).toEqual(asked);
    await vi.dynamicImportSettled();
  });

  it("says so and waits for the person when the app cannot be loaded", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    // jsdom has no `reportError`.
    const reported = vi.fn();
    vi.stubGlobal("reportError", reported);

    document.body.innerHTML = new DOMParser().parseFromString(
      readFileSync(resolve(import.meta.dirname, "../src/index.html"), "utf8"),
      "text/html",
    ).body.innerHTML;

    // The entry exports nothing, so it is loaded by name, not imported.
    await vi.importActual("../src/main");
    await vi.dynamicImportSettled();

    expect(document.body.textContent).toContain(
      "Traycer could not load. Check your connection and reload.",
    );
    // Vitest wraps what a mock factory throws.
    expect(reported).toHaveBeenCalledWith(expect.any(Error));
    expect(reload).not.toHaveBeenCalled();
    document.querySelector("button")?.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
