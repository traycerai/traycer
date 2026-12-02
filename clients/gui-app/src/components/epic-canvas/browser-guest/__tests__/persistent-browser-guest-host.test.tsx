import { useRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PersistentBrowserGuestHost } from "@/components/epic-canvas/browser-guest/persistent-browser-guest-host";
import { usePublishBrowserGuestTile } from "@/components/epic-canvas/browser-guest/use-publish-browser-guest-tile";
import { registerHostedPaneActivationClaim } from "@/components/epic-canvas/pane-activation";
import {
  activateHostedTopLevelSurface,
  registerHostedTopLevelActivationClaims,
} from "@/components/epic-canvas/surface-host/hosted-top-level-activation";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { browserGuestOverlay } from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { tabRefKey, type StripItem } from "@/stores/tabs/layout";
import type { HeaderTab } from "@/stores/tabs/types";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import type { BrowserViewGuestMountRequested } from "@traycer-clients/shared/platform/browser-view";

const HOST_TEST_ID = "persistent-browser-guest-host";
const REGISTRATION_A = "reg-a";
const PARTITION_A = "persist:guest-a";
const SURFACE_TEST_ID = `tile-surface-${REGISTRATION_A}`;

function mountRequest(
  registrationId: string,
  partition: string,
): BrowserViewGuestMountRequested {
  return {
    registrationId,
    partition,
  };
}

function queryHost(): HTMLElement | null {
  const host = document.querySelector(`[data-testid="${HOST_TEST_ID}"]`);
  return host instanceof HTMLElement ? host : null;
}

function queryWrapper(registrationId: string): HTMLElement | null {
  const wrapper = document.querySelector(
    `[data-browser-guest-registration="${registrationId}"]`,
  );
  return wrapper instanceof HTMLElement ? wrapper : null;
}

function wrapperState(registrationId: string): string | null {
  return (
    queryWrapper(registrationId)?.getAttribute("data-browser-guest-state") ??
    null
  );
}

function TileProbe(props: { readonly viewTabId: string }) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  usePublishBrowserGuestTile({
    surfaceRef,
    stageRef: null,
    registrationId: REGISTRATION_A,
    viewport: null,
    instanceId: "tile-1",
    viewTabId: props.viewTabId,
    viewTabKind: "epic",
    paneId: "pane-1",
    presented: true,
    tileKey: null,
  });
  return <div ref={surfaceRef} data-testid={SURFACE_TEST_ID} />;
}

function HostApp(props: {
  readonly bridge: FakeBrowserViewBridge;
  readonly viewTabId: string;
}) {
  return (
    <RunnerHostProvider
      runnerHost={createFakeRunnerHost({ browserView: props.bridge })}
    >
      <PersistentBrowserGuestHost />
      <TileProbe viewTabId={props.viewTabId} />
    </RunnerHostProvider>
  );
}

function epicTab(id: string): HeaderTab {
  return {
    kind: "epic",
    id,
    epicId: id,
    hostId: null,
    route: `/epic/${id}`,
    name: id,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
    appearance: null,
  };
}

afterEach(() => {
  // Unmount tears the host down through the component's own disposer;
  // publisher owners clear their placements on the same pass.
  cleanup();
});

describe("PersistentBrowserGuestHost", () => {
  it("does not create a webview host when the runner has no browserView", () => {
    render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <PersistentBrowserGuestHost />
      </RunnerHostProvider>,
    );

    expect(queryHost()).toBeNull();
    expect(document.querySelectorAll("webview")).toHaveLength(0);
  });

  it("keeps a mounted publisher presented across browserView replacement", () => {
    const firstBridge = new FakeBrowserViewBridge({});
    const view = render(<HostApp bridge={firstBridge} viewTabId="view-1" />);
    const firstHost = queryHost();
    if (firstHost === null) throw new Error("expected persistent host");
    const surface = document.querySelector(
      `[data-testid="${SURFACE_TEST_ID}"]`,
    );
    if (!(surface instanceof HTMLElement)) {
      throw new Error("expected tile surface");
    }

    firstBridge.emitGuestMountRequested(
      mountRequest(REGISTRATION_A, PARTITION_A),
    );
    const firstGuest = queryWrapper(REGISTRATION_A);
    if (firstGuest === null) throw new Error("expected presented guest");
    expect(wrapperState(REGISTRATION_A)).toBe("presented");

    const secondBridge = new FakeBrowserViewBridge({});
    view.rerender(<HostApp bridge={secondBridge} viewTabId="view-1" />);
    const replacementHost = queryHost();
    if (replacementHost === null) {
      throw new Error("expected replacement persistent host");
    }
    expect(replacementHost).not.toBe(firstHost);
    expect(queryWrapper(REGISTRATION_A)).toBeNull();
    expect(document.querySelector(`[data-testid="${SURFACE_TEST_ID}"]`)).toBe(
      surface,
    );

    firstBridge.emitGuestMountRequested(
      mountRequest(REGISTRATION_A, PARTITION_A),
    );
    expect(queryWrapper(REGISTRATION_A)).toBeNull();

    secondBridge.emitGuestMountRequested(
      mountRequest(REGISTRATION_A, PARTITION_A),
    );
    const remounted = queryWrapper(REGISTRATION_A);
    if (remounted === null) throw new Error("expected remounted guest");
    const remountedClipper = remounted.parentElement;
    if (remountedClipper === null) {
      throw new Error("expected remounted guest clipper");
    }
    const remountedSheetClipper = remountedClipper.parentElement;
    if (remountedSheetClipper === null) {
      throw new Error("expected remounted sheet clipper");
    }
    expect(remounted).not.toBe(firstGuest);
    expect(remountedSheetClipper.parentNode).toBe(replacementHost);
    expect(remountedSheetClipper.dataset.browserGuestSheet).toBe("view-1");
    expect(remounted.parentNode).toBe(remountedClipper);
    expect(wrapperState(REGISTRATION_A)).toBe("presented");

    view.unmount();
    expect(queryHost()).toBeNull();
    expect(queryWrapper(REGISTRATION_A)).toBeNull();
    secondBridge.emitGuestMountRequested(
      mountRequest(REGISTRATION_A, PARTITION_A),
    );
    expect(queryHost()).toBeNull();
    expect(queryWrapper(REGISTRATION_A)).toBeNull();
  });

  it("makes a split's other tab and its pane active, once each, from what is drawn over its page", () => {
    const left = epicTab("epic-a");
    const right = epicTab("epic-b");
    const activeItem: StripItem = {
      kind: "tab",
      id: "tab:epic:epic-a",
      ref: { kind: "epic", id: left.id },
    };
    const activatedTabs: string[] = [];
    function claimTopLevel(
      owner: EventTarget | null,
      _target: EventTarget | null,
      defaultPrevented: boolean,
    ): void {
      activateHostedTopLevelSurface(owner, defaultPrevented, {
        tabsByRefKey: new Map([
          [tabRefKey(left), left],
          [tabRefKey(right), right],
        ]),
        activeItem,
        activate: (tab) => activatedTabs.push(tab.id),
      });
    }
    const stopTopLevel = registerHostedTopLevelActivationClaims({
      claimFocus: claimTopLevel,
      claimPointerDown: claimTopLevel,
    });
    const paneClaims = { claimFocus: vi.fn(), claimPointerDown: vi.fn() };
    const stopPane = registerHostedPaneActivationClaim(
      right.id,
      "pane-1",
      paneClaims,
    );
    try {
      const bridge = new FakeBrowserViewBridge({});
      render(<HostApp bridge={bridge} viewTabId={right.id} />);
      bridge.emitGuestMountRequested(mountRequest(REGISTRATION_A, PARTITION_A));
      const overlay = browserGuestOverlay(REGISTRATION_A);
      if (overlay === null) throw new Error("expected the guest's overlay");
      const field = document.createElement("input");
      overlay.appendChild(field);

      field.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      field.focus();

      expect(activatedTabs).toEqual([right.id, right.id]);
      expect(paneClaims.claimPointerDown).toHaveBeenCalledOnce();
      expect(paneClaims.claimFocus).toHaveBeenCalledOnce();
    } finally {
      stopPane();
      stopTopLevel();
    }
  });
});
