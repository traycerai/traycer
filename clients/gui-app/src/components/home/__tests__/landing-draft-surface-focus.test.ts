import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  hasPrimaryFocusIntent,
  resetPrimaryFocusCoordinatorForTests,
} from "@/lib/focus/primary-focus-coordinator";
import { resetTerminalFocusRegistryForTests } from "@/lib/terminals/terminal-focus-registry";
import { markBrowserGuestTile } from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { registerComposerFocus } from "@/lib/composer/composer-focus-registry";
import { restoreLandingSurfaceFocus } from "../landing-surface-focus-restore";
import { createForwardingGuestCatcher } from "./presented-browser-guest-catcher";

const DRAFT_ID = "draft-a";
const GUEST_REGISTRATION_ID = "landing-browser-guest";

function mountSurface(): {
  readonly surface: HTMLDivElement;
  readonly previous: HTMLButtonElement;
} {
  const surface = document.createElement("div");
  const previous = document.createElement("button");
  surface.appendChild(previous);
  document.body.appendChild(surface);
  return { surface, previous };
}

function mountBrowserGuestPage(
  surface: HTMLElement,
  state: "presented" | "retained",
): HTMLElement {
  const tile = document.createElement("div");
  markBrowserGuestTile(tile, GUEST_REGISTRATION_ID);
  surface.appendChild(tile);

  const wrapper = document.createElement("div");
  wrapper.setAttribute(
    "data-browser-guest-registration",
    GUEST_REGISTRATION_ID,
  );
  wrapper.setAttribute("data-browser-guest-state", state);
  const webview = document.createElement("webview");
  webview.tabIndex = 0;
  wrapper.appendChild(webview);
  document.body.appendChild(wrapper);
  return webview;
}

function mountBrowserGuestCatcher(surface: HTMLElement): {
  readonly catcher: HTMLDivElement;
  readonly webview: HTMLElement;
} {
  const webview = mountBrowserGuestPage(surface, "presented");
  const wrapper = webview.parentElement;
  if (!(wrapper instanceof HTMLElement)) {
    throw new Error("expected presented browser guest wrapper");
  }
  const catcher = createForwardingGuestCatcher(webview);
  wrapper.appendChild(catcher);
  return { catcher, webview };
}

beforeEach(() => {
  useLandingPanelStore.getState().resetForTests();
  resetTerminalFocusRegistryForTests();
  resetPrimaryFocusCoordinatorForTests();
});

afterEach(() => {
  document.body.innerHTML = "";
  useLandingPanelStore.getState().resetForTests();
  resetTerminalFocusRegistryForTests();
  resetPrimaryFocusCoordinatorForTests();
});

/**
 * The surface ranks a MAXIMIZED panel's terminal above the element that last
 * held focus. A maximized panel showing a browser tab has no terminal to rank,
 * and a terminal focus request aimed at that row would park forever - so the
 * ranking has to fall through to the element instead.
 */
describe("restoreLandingSurfaceFocus", () => {
  it("restores focus to a presented browser page owned by the surface", () => {
    const { surface } = mountSurface();
    const webview = mountBrowserGuestPage(surface, "presented");

    restoreLandingSurfaceFocus(DRAFT_ID, surface, webview);

    expect(document.activeElement).toBe(webview);
  });

  it("does not restore focus to a retained browser page", () => {
    const { surface } = mountSurface();
    const webview = mountBrowserGuestPage(surface, "retained");

    restoreLandingSurfaceFocus(DRAFT_ID, surface, webview);

    expect(document.activeElement).toBe(document.body);
  });

  it("restores through a presented guest catcher to its browser page", () => {
    const { surface } = mountSurface();
    const { catcher, webview } = mountBrowserGuestCatcher(surface);
    const composer = document.createElement("button");
    document.body.appendChild(composer);
    const unregisterComposer = registerComposerFocus(
      "landing-focus-test",
      {
        focus: () => composer.focus(),
        containsActiveElement: (active) => active === composer,
        isEligible: () => composer.isConnected,
      },
      true,
      () => true,
    );

    try {
      restoreLandingSurfaceFocus(DRAFT_ID, surface, catcher);

      expect(document.activeElement).toBe(webview);
    } finally {
      unregisterComposer();
    }
  });

  it("restores the previous element when the maximized panel's active row is a browser tab", () => {
    const store = useLandingPanelStore.getState();
    store.addTab({
      kind: "browser",
      instanceId: "browser-instance",
      hostId: "host-a",
      sessionId: "browser-session",
      tabId: "browser-tab",
      name: "example.com",
      titleSource: "default",
    });
    store.activateTab("browser-instance");
    store.setPanelOpen(DRAFT_ID, true);
    store.setPanelMaximized(DRAFT_ID, true);
    const { surface, previous } = mountSurface();

    restoreLandingSurfaceFocus(DRAFT_ID, surface, previous);

    expect(document.activeElement).toBe(previous);
    expect(
      hasPrimaryFocusIntent(
        (target) =>
          target.kind === "terminal" &&
          target.instanceId === "browser-instance",
      ),
    ).toBe(false);
  });

  it("still hands a maximized panel's terminal row the keyboard", () => {
    const store = useLandingPanelStore.getState();
    store.addTab({
      kind: "terminal",
      instanceId: "terminal-instance",
      sessionId: "terminal-session",
      hostId: "host-a",
      cwd: "/work/repo",
      name: "shell",
      titleSource: "default",
    });
    store.activateTab("terminal-instance");
    store.setPanelOpen(DRAFT_ID, true);
    store.setPanelMaximized(DRAFT_ID, true);
    const { surface, previous } = mountSurface();

    restoreLandingSurfaceFocus(DRAFT_ID, surface, previous);

    expect(document.activeElement).not.toBe(previous);
    expect(
      hasPrimaryFocusIntent(
        (target) =>
          target.kind === "terminal" &&
          target.instanceId === "terminal-instance",
      ),
    ).toBe(true);
  });
});
