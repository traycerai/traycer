import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_DATA_PERSON_KEY } from "@traycer-clients/shared/auth/web-session/app-data-person";
import { serializedSignIn } from "@traycer-clients/shared/auth/web-session/__tests__/web-page";
import { WEB_SESSION_KEY } from "@traycer-clients/shared/auth/web-session/record";

const app = vi.hoisted(() => ({
  startApp: vi.fn(() => Promise.resolve()),
}));

vi.mock("../src/app", () => app);

const WEBSITE = "https://app.traycer.ai";

/** Opens a task address and runs the entry, as a page load does. */
async function open(webAppOrigin: string | null) {
  const replace = vi.fn();
  vi.stubGlobal("__TRAYCER_WEB_CONFIG__", { webAppOrigin });
  vi.stubGlobal("location", {
    origin: WEBSITE,
    hostname: new URL(WEBSITE).hostname,
    pathname: "/task/1",
    search: "?q=a%26b",
    hash: "#part=2",
    replace,
  });
  vi.resetModules();
  // The entry exports nothing, so it is loaded by name, not imported.
  await vi.importActual("../src/main");
  await vi.dynamicImportSettled();
  return replace;
}

describe("the web entry for a signed-out person", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    app.startApp.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["nothing stored", null],
    ["a signed-out record", serializedSignIn(null)],
  ])("goes to sign-in, without the app, with %s", async (_name, stored) => {
    if (stored !== null) localStorage.setItem(WEB_SESSION_KEY, stored);

    const replaced = await open(WEBSITE);

    expect(replaced).toHaveBeenCalledExactlyOnceWith(
      "/login?redirectTo=%2Ftask%2F1%3Fq%3Da%2526b%23part%3D2",
    );
    expect(app.startApp).not.toHaveBeenCalled();
  });

  it.each([
    ["a sign-in", WEB_SESSION_KEY, serializedSignIn("user-1"), WEBSITE],
    ["a value it cannot read", WEB_SESSION_KEY, "not json", WEBSITE],
    [
      "a newer build's record",
      WEB_SESSION_KEY,
      '{"v":3,"session":null}',
      WEBSITE,
    ],
    ["data left to clean up", APP_DATA_PERSON_KEY, "user-1", WEBSITE],
    ["a contributor's address", "unrelated", "x", "http://localhost:5317"],
    ["no website address baked in", "unrelated", "x", null],
  ])("loads the app with %s", async (_name, key, value, webAppOrigin) => {
    localStorage.setItem(key, value);
    const written = vi.spyOn(Document.prototype, "cookie", "set");

    const replaced = await open(webAppOrigin);

    expect(written).not.toHaveBeenCalled();
    expect(replaced).not.toHaveBeenCalled();
    expect(app.startApp).toHaveBeenCalledOnce();
  });

  it("removes a stale website hint before it goes to sign-in", async () => {
    const written = vi.spyOn(Document.prototype, "cookie", "set");

    await open(WEBSITE);

    expect(written.mock.calls).toEqual([
      [
        "traycer_web_app=; Domain=traycer.ai; Path=/; Secure; SameSite=Lax; Max-Age=0",
      ],
    ]);
  });

  // Another tab's sign-out cleans up the browser's shared storage and clears the
  // note, but cannot reach the connect attempts this tab keeps.
  it.each([
    ["on the way to sign-in", null],
    ["before the app loads to clean up", "user-1"],
  ])("removes this tab's connect attempts %s", async (_name, noted) => {
    if (noted !== null) localStorage.setItem(APP_DATA_PERSON_KEY, noted);
    sessionStorage.setItem("traycer.connector-returns:user-1:family-1", "[]");

    await open(WEBSITE);

    expect(sessionStorage.length).toBe(0);
  });

  it("loads the app when storage is blocked", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });

    const replaced = await open(WEBSITE);

    expect(replaced).not.toHaveBeenCalled();
    expect(app.startApp).toHaveBeenCalledOnce();
  });
});
