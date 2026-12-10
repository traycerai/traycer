import { describe, expect, it, vi } from "vitest";
import {
  createHarness,
  type BrowserDebugSessionHarness,
} from "./browser-debug-session-test-support";

vi.mock("../../app/logger", () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
  },
  describeLogError: (err: unknown) => String(err),
}));

const ORIGIN = "https://example.com";

/**
 * A session whose guest sits on the last of these history entries, each
 * written `<transition> <path>`, and answers each step of a fresh visit.
 */
function harnessOn(...entries: readonly string[]): BrowserDebugSessionHarness {
  const harness = createHarness();
  const { responses } = harness.webContents.debugger;
  responses.set("Page.getNavigationHistory", {
    currentIndex: entries.length - 1,
    entries: entries.map((entry) => {
      const [transitionType, path] = entry.split(" ");
      return { url: `${ORIGIN}${path}`, transitionType };
    }),
  });
  responses.set("Page.getFrameTree", { frameTree: { frame: { id: "main" } } });
  responses.set("Page.createIsolatedWorld", { executionContextId: 7 });
  responses.set("Runtime.evaluate", { result: { type: "undefined" } });
  return harness;
}

function methodsSent({ webContents }: BrowserDebugSessionHarness): string[] {
  return webContents.debugger.commands.map(({ method }) => method);
}

describe("BrowserDebugSession.reloadGuest", () => {
  it.each([
    {
      row: "a GET form's entry, query kept and fragment dropped",
      entries: ["typed /", "form_submit /search?q=a#top"],
      ignoreCache: false,
      visits: "/search?q=a",
    },
    {
      row: "a hard reload",
      entries: ["typed /", "form_submit /result"],
      ignoreCache: true,
      visits: "/result",
    },
    {
      row: "in-page anchors after the submit",
      entries: ["form_submit /result", "link /result#a", "link /result#b"],
      ignoreCache: false,
      visits: "/result",
    },
  ])(
    "visits a form's page afresh from an isolated world: $row",
    async ({ entries, ignoreCache, visits }) => {
      const { session, webContents } = harnessOn(...entries);

      await session.reloadGuest(ignoreCache);

      expect(webContents.debugger.commands.slice(2)).toEqual([
        {
          method: "Page.createIsolatedWorld",
          params: {
            frameId: "main",
            worldName: "traycerFreshVisit",
            grantUniversalAccess: false,
          },
          sessionId: undefined,
        },
        {
          method: "Runtime.evaluate",
          params: {
            contextId: 7,
            expression: `location.replace("${ORIGIN}${visits}")`,
          },
          sessionId: undefined,
        },
      ]);
      expect(webContents.reloads).toEqual([]);
    },
  );

  it.each([
    {
      row: "no form led there",
      entries: ["typed /", "link /result"],
      ignoreCache: false,
      reload: "reload",
    },
    {
      row: "no form led there, hard",
      entries: ["typed /", "link /result"],
      ignoreCache: true,
      reload: "reloadIgnoringCache",
    },
    {
      row: "the form's page is at another address",
      entries: ["form_submit /result", "link /other"],
      ignoreCache: false,
      reload: "reload",
    },
    {
      row: "another address lies between it and the form's entry",
      entries: ["form_submit /result", "link /other", "link /result"],
      ignoreCache: false,
      reload: "reload",
    },
    {
      row: "a plain link led back to the same address after the submit",
      entries: ["typed /", "form_submit /result", "link /result"],
      ignoreCache: false,
      reload: "reload",
    },
    {
      row: "a plain link led back to the same address after the submit, hard",
      entries: ["typed /", "form_submit /result", "link /result"],
      ignoreCache: true,
      reload: "reloadIgnoringCache",
    },
  ])("reloads as ever: $row", async ({ entries, ignoreCache, reload }) => {
    const harness = harnessOn(...entries);

    await harness.session.reloadGuest(ignoreCache);

    expect(harness.webContents.reloads).toEqual([reload]);
    expect(methodsSent(harness)).toEqual(["Page.getNavigationHistory"]);
  });

  describe.each([
    [false, "reload"],
    [true, "reloadIgnoringCache"],
  ] as const)(
    "a fresh visit that cannot be started (ignoreCache %s)",
    (ignoreCache, reload) => {
      it.each<[string, (harness: BrowserDebugSessionHarness) => void]>([
        [
          "a step rejects",
          ({ webContents }) => {
            webContents.debugger.failures.set(
              "Page.createIsolatedWorld",
              new Error("no frame"),
            );
          },
        ],
        [
          "the frame tree names no frame",
          ({ webContents }) => {
            webContents.debugger.responses.set("Page.getFrameTree", {});
          },
        ],
        [
          "no world is created",
          ({ webContents }) => {
            webContents.debugger.responses.set("Page.createIsolatedWorld", {});
          },
        ],
        [
          "the script throws",
          ({ webContents }) => {
            webContents.debugger.responses.set("Runtime.evaluate", {
              exceptionDetails: { text: "Uncaught" },
            });
          },
        ],
      ])("reloads as before when %s", async (_when, breakVisit) => {
        const harness = harnessOn("form_submit /result");
        breakVisit(harness);

        await harness.session.reloadGuest(ignoreCache);

        expect(harness.webContents.reloads).toEqual([reload]);
      });
    },
  );

  it.each<[string, (harness: BrowserDebugSessionHarness) => void]>([
    ["the session is disposed", ({ session }) => session.dispose()],
    [
      "the debugger cannot attach",
      ({ webContents }) => {
        vi.spyOn(webContents.debugger, "attach").mockImplementation(() => {
          throw new Error("Another debugger is already attached");
        });
      },
    ],
    [
      "the history read fails",
      ({ webContents }) => {
        webContents.debugger.failures.set(
          "Page.getNavigationHistory",
          new Error("read failed"),
        );
      },
    ],
  ])("reloads as before when %s", async (_when, breakRead) => {
    const harness = harnessOn("form_submit /result");
    breakRead(harness);

    await expect(harness.session.reloadGuest(false)).resolves.toBeUndefined();

    expect(harness.webContents.reloads).toEqual(["reload"]);
  });

  it("reads and visits over a bare attachment it lets go of", async () => {
    const harness = harnessOn("form_submit /result");

    await harness.session.reloadGuest(false);

    expect(methodsSent(harness)).toEqual([
      "Page.getNavigationHistory",
      "Page.getFrameTree",
      "Page.createIsolatedWorld",
      "Runtime.evaluate",
    ]);
    expect(harness.webContents.debugger.attached).toBe(false);
  });
});
