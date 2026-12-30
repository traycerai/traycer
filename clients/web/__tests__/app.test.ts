import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Root } from "react-dom/client";

const steps = vi.hoisted(() => ({
  hosted: vi.fn(),
  proof: vi.fn(),
  runnerHost: vi.fn(),
  reload: vi.fn(),
  /** The person the app has on screen. */
  shown: { profile: null as { userId: string } | null },
}));

/** What the page holds open, so that a browser can be sent to. */
const channels = vi.hoisted(() => {
  const listening: string[] = [];
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      constructor(private readonly name: string) {}
      addEventListener(type: string): void {
        listening.push(`${this.name} ${type}`);
      }
      postMessage(): void {}
    },
  );
  return { listening };
});

/** Every root a start mounted, so that its test can take it down. */
const roots = vi.hoisted((): Root[] => []);

vi.mock("react-dom/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-dom/client")>();
  return {
    ...original,
    createRoot: (container: Element): Root => {
      const root = original.createRoot(container);
      roots.push(root);
      return root;
    },
  };
});
vi.mock("@traycer-clients/gui-app", () => ({
  analyticsPlatform: () => "other",
  hostRpcRegistry: {},
  initializeWindowLineage: vi.fn(),
  preloadDraftSurfaceProvider: vi.fn(),
  preloadEpicSurface: vi.fn(),
  preloadLandingDraftSurface: vi.fn(),
  reloadRendererWindow: steps.reload,
  useAuthStore: { getState: () => steps.shown },
  setArtifactPages: vi.fn(),
  setArtifactSharingDogfoodEnvironment: vi.fn(),
  setHostedSignIn: steps.hosted,
  setHostRepairVersion: vi.fn(),
  setWebApp: vi.fn(),
  TraycerApp: () => null,
  WorkerSandboxArtifacts: class {},
  DESKTOP_RETENTION_PROFILE: {},
  MOBILE_RETENTION_PROFILE: {},
  isPhoneOrTabletBrowser: () => false,
  setRetentionProfile: vi.fn(),
  startBrowserKeyboardInset: vi.fn(),
  useKeybindingStore: { persist: { rehydrate: vi.fn() } },
}));
vi.mock("@traycer-clients/shared/auth/web-session/browser-proof", () => ({
  installBrowserProof: steps.proof,
}));
vi.mock("../src/web-runner-host", () => ({
  WebRunnerHost: class {
    constructor() {
      steps.runnerHost();
    }
  },
}));

import { serializedSignIn } from "@traycer-clients/shared/auth/web-session/__tests__/web-page";
import { WEB_SESSION_KEY } from "@traycer-clients/shared/auth/web-session/record";

/** A page's own start: its modules, and the channel they open, are new. */
async function startApp(): Promise<void> {
  const app = await import("../src/app");
  await app.startApp();
}

function storeSignIn(userId: string | null): void {
  localStorage.setItem(WEB_SESSION_KEY, serializedSignIn(userId));
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  document.body.hidden = false;
  document.body.style.opacity = "";
  localStorage.clear();
  vi.clearAllMocks();
  vi.resetModules();
  channels.listening.length = 0;
  const added = vi.spyOn(window, "addEventListener");
  return () => {
    // React draws a root on a later turn of the event loop. One left mounted
    // can get that turn after jsdom is gone, and throws on `window`.
    for (const root of roots.splice(0)) root.unmount();
    for (const [type, listener, options] of added.mock.calls) {
      window.removeEventListener(type, listener, options);
    }
    added.mockRestore();
  };
});

afterEach(() => {
  Object.assign(__TRAYCER_WEB_CONFIG__, { webAppOrigin: null });
});

describe("the web shell's start", () => {
  it.each([
    [true, "refuse"],
    [false, "allow"],
  ])(
    "on the website's own address: %s, and a browser with no key is told to %s",
    async (hosted, unboundSignIn) => {
      Object.assign(__TRAYCER_WEB_CONFIG__, {
        webAppOrigin: hosted
          ? window.location.origin
          : "https://app.traycer.invalid",
      });

      await startApp();

      expect(steps.hosted).toHaveBeenCalledWith(hosted);
      expect(steps.proof).toHaveBeenCalledWith({
        authnBaseUrl: __TRAYCER_WEB_CONFIG__.authnBaseUrl,
        serverBaseUrl: __TRAYCER_WEB_CONFIG__.serverBaseUrl,
        unboundSignIn,
      });
      // The runner host is what first talks to the sign-in server.
      expect(steps.proof.mock.invocationCallOrder[0]).toBeLessThan(
        steps.runnerHost.mock.invocationCallOrder[0],
      );
    },
  );

  it.each([
    ["is gone", "after", "user-1", null, false],
    ["went", "before", "user-1", null, false],
    ["became another person's", "before", "user-1", "user-2", false],
    ["is still theirs", "after", "user-1", "user-1", true],
    ["is gone and nobody is on screen", "before", null, null, false],
  ])(
    "back from the Back button's cache, when the sign-in %s (changed %s the page left)",
    async (_sign, when, shown, stored, uncovered) => {
      steps.shown.profile = shown === null ? null : { userId: shown };
      storeSignIn("user-1");
      await startApp();
      if (when === "before") storeSignIn(stored);
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      );
      // Blank as it goes: the browser paints it before `pageshow` is heard.
      expect(document.body.style.opacity).toBe("0");
      if (when === "after") storeSignIn(stored);

      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      );

      expect(document.body.style.opacity).toBe(uncovered ? "" : "0");
      expect(document.body.hidden).toBe(!uncovered);
      expect(steps.reload).toHaveBeenCalledTimes(uncovered ? 0 : 1);
    },
  );

  it("holds the channel a change of person is sent on, from its start", async () => {
    await startApp();

    expect(channels.listening).toContain("traycer-web-session-person message");
  });

  it("leaves a page the browser will not keep as it is", async () => {
    await startApp();

    window.dispatchEvent(new PageTransitionEvent("pagehide"));

    expect(document.body.style.opacity).toBe("");
  });
});
