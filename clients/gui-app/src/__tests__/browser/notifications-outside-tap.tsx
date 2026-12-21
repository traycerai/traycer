import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { CanvasMovingLayer } from "@/components/canvas-artifact/canvas-moving-layer";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { MobileStripFormContext } from "@/components/layout/tabs/mobile-strip-form-context";
import { SideStripNavRows } from "@/components/layout/tabs/side-strip/side-strip-nav-rows";
import { setCanvasPageOpener, type CanvasPage } from "@/lib/canvas-page";
import { useAuthStore } from "@/stores/auth/auth-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE NOTIFICATION CENTER BESIDE WHAT IT LIES OVER, in real Chrome.
 *
 * The phone shell's rail (the real strip nav rows in the strip's `rail` form)
 * opens the notification center as a drawer over the stage beside it. The
 * stage holds what `?behind=` names:
 *
 * - `chat`: ordinary app content, the control.
 * - `canvas`: the real `CanvasMovingLayer`, which holds a canvas's moving part.
 *   With `?canvasPage=1` it is drawn in a canvas page, as on the iOS shell:
 *   a second document whose touch map (`setTouchAreas`) is left on
 *   `window.__canvasTouchMap`, the rule the shell routes every touch by.
 */

useAuthStore.getState().setSignedIn(
  {
    userId: "fixture-user",
    userName: "Ada Lovelace",
    email: "ada@example.com",
    avatarUrl: null,
  },
  { userId: "fixture-user", username: "ada" },
  [],
);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "notifications-outside-tap",
  extra: {},
});

const params = new URLSearchParams(window.location.search);
const BEHIND = params.get("behind") ?? "chat";

/**
 * A canvas page of the fixture's own: a same-origin frame outside `body`, so
 * the app's page walk never meets it, recording the touch map it is sent.
 */
function openRecordingPage(): CanvasPage | null {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;visibility:hidden";
  document.documentElement.append(frame);
  const page = frame.contentDocument;
  if (page === null) return null;
  return {
    document: page,
    postToFrame: () => undefined,
    setTouchAreas: (areas, exclusions) => {
      Object.assign(window, { __canvasTouchMap: { areas, exclusions } });
    },
    setSharpness: () => undefined,
    close: () => frame.remove(),
  };
}

if (params.get("canvasPage") === "1") setCanvasPageOpener(openRecordingPage);

function Stage(): ReactNode {
  if (BEHIND === "canvas")
    return (
      <div data-testid="stage" className="relative h-full">
        <CanvasMovingLayer
          className=""
          style={{ height: "100%" }}
          zoom={1}
          onDrawnInCanvasPage={(drawn) => {
            document.body.dataset.canvasDrawnInPage = String(drawn);
          }}
        >
          <div style={{ width: 2000, height: 2000 }}>Board</div>
        </CanvasMovingLayer>
      </div>
    );
  return (
    <div data-testid="stage" className="h-full p-6">
      <p>A chat's messages, ordinary content of the app's page.</p>
    </div>
  );
}

export function Page(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <div className="flex h-safe-dvh bg-background text-foreground">
        <MobileStripFormContext.Provider value="rail">
          <ColumnEdgeContext.Provider value="left">
            <nav className="relative flex h-full w-15 shrink-0 flex-col gap-1 p-2">
              <SideStripNavRows variant="collapsed" />
            </nav>
          </ColumnEdgeContext.Provider>
        </MobileStripFormContext.Provider>
        <main className="min-w-0 flex-1">
          <Stage />
        </main>
      </div>
    </FixtureProviders>
  );
}

mountFixturePage(Page);
