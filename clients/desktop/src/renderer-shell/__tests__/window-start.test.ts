import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALICE,
  answerAsCloud,
  BOB,
  chatOpen,
  electronOf,
  finishTour,
  knowLocalHost,
  leaveAliceSignedIn,
  removeSavedFiles,
  savedTab,
  saveWindows,
  settled,
  signInElsewhere,
  signOutElsewhere,
  startMain,
  world,
  type Main,
} from "./early-start.fixture";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import { markHostRemovedByUser } from "../../electron-main/host/host-removal-state";
import type { ReactNode } from "react";
import type { DesktopPreloadBridge } from "../desktop-runner-host";

// The window's whole start, from its first module to its tabs, over the real
// main. `asksEarly: false` is the window that asks main nothing before the
// app's own code does: what goes wrong early has to end where it ends.

let main: Main;
/** What takes the page away again, once its test is over. */
const closing: Array<() => void> = [];

interface Drawing {
  readonly tabs: readonly string[];
  readonly text: string;
}

interface StartedWindow {
  /** Every state of the page that was drawn, from the first. */
  readonly drawings: Drawing[];
}

function drawn(): Drawing {
  return {
    tabs: [...document.querySelectorAll('[data-testid^="tab-epic-"]')].map(
      (tab) => tab.textContent,
    ),
    text: document.body.textContent,
  };
}

/**
 * Starts `windowId`'s page. `meanwhile` runs once main has answered what the
 * page's first module asks, while the app's code is still loading. The
 * question `slow` names is answered only after the first drawing.
 */
async function startWindow(
  windowId: string,
  start: {
    readonly asksEarly: boolean;
    readonly meanwhile: () => void | Promise<void>;
    readonly slow: string | null;
  },
): Promise<StartedWindow> {
  const page = main.openWindow(windowId);
  const firstDrawing = Promise.withResolvers<void>();
  if (start.slow !== null)
    page.slow = { channel: start.slow, until: firstDrawing.promise };
  const drawings: Drawing[] = [];
  const draw = (): void => {
    drawings.push(drawn());
  };
  vi.resetModules();
  vi.doMock("electron", () => electronOf(page));
  // The shipped React runs each effect once.
  vi.doMock("react", async (original) => {
    const react = await original<typeof import("react")>();
    return { ...react, StrictMode: react.Fragment };
  });
  vi.doMock("react-dom/client", async (original) => {
    const client = await original<typeof import("react-dom/client")>();
    const { createElement, Profiler } = await import("react");
    return {
      ...client,
      createRoot: (...args: Parameters<typeof client.createRoot>) => {
        const root = client.createRoot(...args);
        closing.push(() => root.unmount());
        return {
          render: (app: ReactNode) =>
            root.render(
              createElement(Profiler, { id: "window", onRender: draw }, app),
            ),
          unmount: () => root.unmount(),
        };
      },
    };
  });
  vi.doMock("../ask-early", async (original) => {
    const { askEarly } = await original<typeof import("../ask-early")>();
    return {
      askEarly: start.asksEarly
        ? askEarly
        : (bridge: DesktopPreloadBridge) => ({
            served: bridge,
            holdAccount: () => undefined,
          }),
    };
  });
  vi.doMock("../renderer-app", async (original) => {
    const app = await original<typeof import("../renderer-app")>();
    // Two imports that cross in a cycle get a half-loaded file from the test's
    // loader, never from a browser: the pages' own files are loaded before.
    await import("@/components/home/landing-draft-surface");
    await settled(page);
    await start.meanwhile();
    return app;
  });
  await import("../../../../gui-app/__tests__/test-browser-apis");
  await import("../../electron-preload/preload-bridge");
  Object.defineProperty(window, "runnerHost", {
    configurable: true,
    value: undefined,
  });
  Object.defineProperty(window, "runnerHostTransport", {
    configurable: true,
    value: page.exposed,
  });
  window.history.replaceState({}, "", "/");
  document.body.innerHTML = '<div id="root"></div>';
  const observer = new MutationObserver(draw);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  closing.push(() => observer.disconnect());
  performance.clearMarks();
  await import("../main");
  await vi.waitFor(
    () => {
      expect(drawings).not.toEqual([]);
    },
    { timeout: 150_000 },
  );
  firstDrawing.resolve();
  return { drawings };
}

function allWasHere(): boolean {
  return performance.getEntriesByName("startup:all-here").length === 1;
}

beforeEach(async () => {
  await leaveAliceSignedIn();
  finishTour();
  world.noticesFirst = true;
  vi.stubGlobal("fetch", answerAsCloud);
});

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) close();
  for (const page of world.pages) await settled(page);
  await main.quit();
  vi.unstubAllGlobals();
  for (const file of ["react", "react-dom/client"]) vi.doUnmock(file);
  vi.doUnmock("../ask-early");
  vi.doUnmock("../renderer-app");
  await removeSavedFiles();
});

function asksWhoSignedIn(input: RequestInfo | URL): boolean {
  const { pathname } = new URL(input instanceof Request ? input.url : input);
  return pathname === "/api/v3/user/negotiated";
}

const NOTHING = (): void => undefined;

/** Kinds of start, and what is on the page at their end. */
const STARTS = [
  {
    when: "nothing changes",
    before: NOTHING,
    meanwhile: NOTHING,
    slow: null,
    drawnAtOnce: true,
    ends: { tabs: [savedTab.name], shows: ALICE },
  },
  {
    when: "a chat was open and this computer's host has run before",
    before: async () => {
      await saveWindows(["window-a"], chatOpen);
      await knowLocalHost();
    },
    meanwhile: NOTHING,
    slow: null,
    drawnAtOnce: true,
    ends: { tabs: [savedTab.name], shows: ALICE },
  },
  {
    when: "main reads the account's settings slowly",
    before: NOTHING,
    meanwhile: NOTHING,
    slow: RunnerHostInvoke.desktopStateLoadAccount,
    drawnAtOnce: false,
    ends: { tabs: [savedTab.name], shows: ALICE },
  },
  {
    when: "the person had removed this computer's host",
    before: markHostRemovedByUser,
    meanwhile: NOTHING,
    slow: null,
    drawnAtOnce: true,
    ends: { tabs: [], shows: "Traycer was removed" },
  },
  {
    when: "the cloud can't be reached",
    before: () => {
      vi.stubGlobal("fetch", () => Promise.reject(new TypeError("no network")));
    },
    meanwhile: NOTHING,
    slow: null,
    drawnAtOnce: true,
    ends: { tabs: [savedTab.name], shows: ALICE },
  },
  {
    when: "the cloud no longer takes the sign-in",
    before: () => {
      vi.stubGlobal(
        "fetch",
        (input: RequestInfo | URL, init: RequestInit | undefined) =>
          asksWhoSignedIn(input)
            ? Promise.resolve(new Response(null, { status: 401 }))
            : answerAsCloud(input, init),
      );
    },
    meanwhile: NOTHING,
    slow: null,
    drawnAtOnce: true,
    ends: { tabs: [savedTab.name], shows: "Sign in" },
  },
  {
    when: "the saved sign-in can't be read",
    before: () => {
      world.credentials = () => Promise.reject(new Error("unreadable"));
    },
    meanwhile: NOTHING,
    slow: null,
    drawnAtOnce: false,
    ends: { tabs: [], shows: "Could not read saved credentials" },
  },
  {
    when: "another window signs Alice out meanwhile",
    before: NOTHING,
    meanwhile: () => signOutElsewhere(main),
    slow: null,
    drawnAtOnce: false,
    ends: { tabs: [], shows: "Welcome to Traycer" },
  },
  {
    when: "another window signs Bob in meanwhile",
    before: NOTHING,
    meanwhile: () => signInElsewhere(main, BOB),
    slow: null,
    drawnAtOnce: false,
    ends: { tabs: [], shows: BOB },
  },
] as const;

describe("a window's start", () => {
  it.each(
    STARTS.flatMap((start) => [
      { ...start, asksEarly: true, form: "one that asks early" },
      { ...start, asksEarly: false, form: "one that doesn't" },
    ]),
  )(
    "ends on the same page when $when: $form",
    async ({ before, meanwhile, slow, asksEarly, drawnAtOnce, ends }) => {
      await before();
      main = await startMain();
      const { drawings } = await startWindow("window-a", {
        asksEarly,
        meanwhile,
        slow,
      });
      const end = {
        tabs: ends.tabs,
        text: expect.stringContaining(ends.shows),
      };

      expect(allWasHere()).toBe(asksEarly && drawnAtOnce);
      if (allWasHere()) expect(drawings[0]).toEqual(end);
      await vi.waitFor(() => expect(drawn()).toEqual(end), { timeout: 20_000 });
      for (const { tabs } of drawings)
        if (tabs.length > 0) expect(tabs).toEqual(ends.tabs);
    },
    200_000,
  );
});
