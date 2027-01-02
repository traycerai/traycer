import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepNextReleaseReady } from "../src/next-release";

const HALF_AN_HOUR_MS = 30 * 60_000;
const ORIGIN = "https://app.traycer.ai";

function page(start: string, files: Readonly<Record<string, string>>): string {
  return `<div id="root"></div>
    <script type="importmap">${JSON.stringify({ imports: files })}</script>
    <script type="module" crossorigin src="${start}"></script>`;
}

const NOW = page("/app-assets/main-1.js", {
  "/app-assets/chat.js": "/app-assets/chat-1.js",
  "/app-assets/shared.js": "/app-assets/shared-1.js",
  "/app-assets/settings.js": "/app-assets/settings-1.js",
});
const NEXT = page("/app-assets/main-2.js", {
  "/app-assets/chat.js": "/app-assets/chat-2.js",
  "/app-assets/shared.js": "/app-assets/shared-1.js",
  "/app-assets/settings.js": "/app-assets/settings-2.js",
});

let used: readonly string[] = [];
let live = NOW;
let asked: string[] = [];
let refuse: string | null = null;
let missing: string | null = null;

/** Lets `count` half hours pass, and what each starts run to its end. */
async function wait(count: number): Promise<readonly string[]> {
  asked = [];
  await vi.advanceTimersByTimeAsync(count * HALF_AN_HOUR_MS);
  return asked;
}

beforeEach(() => {
  vi.useFakeTimers();
  live = NOW;
  refuse = null;
  missing = null;
  used = ["/app-assets/chat-1.js", "/app-assets/shared-1.js"];
  document.body.innerHTML = NOW;
  vi.spyOn(performance, "getEntriesByType").mockImplementation(() =>
    used.map((name) => ({
      name: `${ORIGIN}${name}`,
      entryType: "resource",
      startTime: 0,
      duration: 0,
      toJSON: () => null,
    })),
  );
  vi.stubGlobal("fetch", (address: string) => {
    asked.push(address);
    if (address === refuse) return Promise.reject(new TypeError("offline"));
    return Promise.resolve(
      address === missing
        ? new Response(null, { status: 404 })
        : new Response(address === "/" ? live : "code"),
    );
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the files of the next release", () => {
  it("are left alone while the website is the same", async () => {
    keepNextReleaseReady();

    expect(await wait(2)).toEqual(["/", "/"]);
  });

  it("are fetched once, those this page has used that changed", async () => {
    keepNextReleaseReady();
    live = NEXT;

    expect(await wait(1)).toEqual([
      "/",
      "/app-assets/main-2.js",
      "/app-assets/chat-2.js",
    ]);
    expect(await wait(1)).toEqual(["/"]);
  });

  it("are fetched again for the release after it", async () => {
    keepNextReleaseReady();
    live = NEXT;
    await wait(1);
    live = NEXT.replaceAll("chat-2", "chat-3");

    expect(await wait(1)).toEqual(["/", "/app-assets/chat-3.js"]);
  });

  it("are asked for again after a lost connection", async () => {
    keepNextReleaseReady();
    live = NEXT;
    refuse = "/app-assets/chat-2.js";
    await wait(1);
    refuse = null;

    expect(await wait(1)).toContain("/app-assets/chat-2.js");
  });

  it("are asked for again when the server did not have them yet", async () => {
    keepNextReleaseReady();
    live = NEXT;
    missing = "/app-assets/chat-2.js";
    await wait(1);
    missing = null;

    expect(await wait(1)).toEqual(["/", "/app-assets/chat-2.js"]);
  });

  it("include those of a part the page opens later", async () => {
    keepNextReleaseReady();
    live = NEXT;
    await wait(1);
    used = [...used, "/app-assets/settings-1.js"];

    expect(await wait(1)).toEqual(["/", "/app-assets/settings-2.js"]);
  });

  it("are not fetched in a browser that saves data", async () => {
    vi.stubGlobal("navigator", { connection: { saveData: true } });
    keepNextReleaseReady();
    live = NEXT;

    expect(await wait(1)).toEqual([]);
  });
});
