import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { browserMutationKeys } from "@/lib/query-keys/browser-mutation-keys";
import type { BrowserOpenedTab } from "@traycer/protocol/host/browser/contracts";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import {
  epicScope,
  independentScope,
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import type { LandingBrowserTabRef } from "@/stores/home/landing-panel-store";
import type { LandingBrowserSessionEntries } from "../landing-terminal-authority-fleet";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";
import { DEFAULT_BROWSER_TILE_URL } from "@/stores/epics/canvas/tile-schema/browser-tile";

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
}));

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

vi.mock("sonner", () => ({
  toast: { error: mocks.toastError },
}));

import {
  LANDING_BROWSER_TAB_CAP,
  landingBrowserCapMessage,
  landingBrowserTabCount,
  useLandingBrowserOpenTab,
} from "../use-landing-browser-open-tab";

const HOST_ID = "host-a";

function sessionsState(
  overrides: Partial<BrowserSessionsState>,
): BrowserSessionsState {
  return {
    hostId: HOST_ID,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 0,
    items: [],
    viewports: {},
    setViewport: () => Promise.reject(new Error("not used")),
    reportViewport: () => undefined,
    errorMessage: null,
    retry: () => undefined,
    openTab: () => Promise.reject(new Error("not used in this test")),
    prepareOpenTab: () => {
      throw new Error("not used in this test");
    },
    closeTab: () => Promise.reject(new Error("not used in this test")),
    attachTab: () => Promise.reject(new Error("not used in this test")),
    moveTab: () => Promise.reject(new Error("not used in this test")),
    ...overrides,
  };
}

/** One independent session on `HOST_ID` holding `count` tabs. */
function independentSessionWith(count: number) {
  return sessionInfo({
    sessionId: "independent-session",
    hostId: HOST_ID,
    scope: independentScope(),
    tabs: Array.from({ length: count }, (_unused, index) =>
      tabInfo({ tabId: `tab-${index}`, url: "https://example.com/" }),
    ),
  });
}

function QueryWrapper(props: { readonly children: ReactNode }): ReactNode {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function renderOpener(args: {
  readonly sessions: BrowserSessionsState | null;
  readonly onOpened: (tab: LandingBrowserTabRef) => void;
}) {
  return renderHook(
    () =>
      useLandingBrowserOpenTab({
        hostId: HOST_ID,
        browserSessions:
          args.sessions === null ? {} : { [HOST_ID]: args.sessions },
        onOpened: args.onOpened,
      }),
    { wrapper: QueryWrapper },
  );
}

afterEach(() => {
  cleanup();
  mocks.toastError.mockReset();
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
});

describe("landingBrowserTabCount", () => {
  // The pending latch is keyed by DEVICE, so an ask on one and a later ask on
  // another are both in flight at once. A panel-level slot holding "the row
  // this answer is for" would be read by whichever device replied first,
  // whatever the other had recorded - so the association travels with its own
  // request instead.
  it("hands each answer back the request it was made with", async () => {
    const settles: Array<(identity: BrowserOpenedTab) => void> = [];
    const openTab = vi.fn(
      () =>
        new Promise<BrowserOpenedTab>((resolve) => {
          settles.push(resolve);
        }),
    );
    const answered: Array<{
      readonly tabId: string;
      readonly placeholderInstanceId: string | null;
    }> = [];
    const hostRef: { current: string } = { current: "host-a" };
    const { result, rerender } = renderHook(
      () =>
        useLandingBrowserOpenTab({
          hostId: hostRef.current,
          browserSessions: {
            "host-a": sessionsState({ openTab }),
            "host-b": sessionsState({ openTab }),
          },
          onOpened: (tab, request) => {
            answered.push({
              tabId: tab.tabId,
              placeholderInstanceId: request.placeholderInstanceId,
            });
          },
        }),
      { wrapper: QueryWrapper },
    );

    act(() => {
      result.current.open({ placeholderInstanceId: "placeholder-a" });
    });
    await waitFor(() => {
      expect(openTab).toHaveBeenCalledTimes(1);
    });

    // A different device, so the latch releases and a SECOND ask goes out
    // while the first is still unanswered.
    hostRef.current = "host-b";
    rerender();
    act(() => {
      result.current.open({ placeholderInstanceId: "placeholder-b" });
    });
    await waitFor(() => {
      expect(openTab).toHaveBeenCalledTimes(2);
    });

    // The FIRST device answers second, after the later ask recorded its own
    // row - the ordering a shared slot cannot survive.
    act(() => {
      settles[1]?.({
        sessionId: "session-b",
        tabId: "tab-b",
        handoffToken: null,
      });
    });
    await waitFor(() => {
      expect(answered).toHaveLength(1);
    });
    act(() => {
      settles[0]?.({
        sessionId: "session-a",
        tabId: "tab-a",
        handoffToken: null,
      });
    });
    await waitFor(() => {
      expect(answered).toHaveLength(2);
    });

    expect(answered).toEqual([
      { tabId: "tab-b", placeholderInstanceId: "placeholder-b" },
      { tabId: "tab-a", placeholderInstanceId: "placeholder-a" },
    ]);
  });

  it("has no answer before the device publishes an inventory", () => {
    expect(
      landingBrowserTabCount(
        sessionsState({ inventoryReady: false, items: [] }),
        HOST_ID,
      ),
    ).toBe(null);
    expect(landingBrowserTabCount(null, HOST_ID)).toBe(null);
    expect(landingBrowserTabCount(sessionsState({}), null)).toBe(null);
  });

  // The count answers for tabs ANOTHER window opened, which is why it is read
  // off the device's inventory rather than off the panel's own tab list.
  it("counts every independent tab this device holds, and nothing else", () => {
    const state = sessionsState({
      items: [
        independentSessionWith(2),
        // Another window's independent session on the same device still counts
        // against the cap - the host enforces it per session, and the Start
        // Page puts every panel browser on this device in one.
        sessionInfo({
          sessionId: "second-window",
          hostId: HOST_ID,
          scope: independentScope(),
          tabs: [tabInfo({ tabId: "other-1", url: "https://example.com/" })],
        }),
        // An epic-scoped session on the same device is a canvas tile, not a
        // panel tab.
        sessionInfo({
          sessionId: "epic-session",
          hostId: HOST_ID,
          scope: epicScope("epic-1"),
          tabs: [tabInfo({ tabId: "epic-1", url: "https://example.com/" })],
        }),
        // Another device entirely.
        sessionInfo({
          sessionId: "host-b-session",
          hostId: "host-b",
          scope: independentScope(),
          tabs: [tabInfo({ tabId: "b-1", url: "https://example.com/" })],
        }),
      ],
    });

    expect(landingBrowserTabCount(state, HOST_ID)).toBe(3);
  });
});

describe("useLandingBrowserOpenTab", () => {
  it("adds the ref the device answered with, never an optimistic one", async () => {
    const opened: BrowserOpenedTab = {
      sessionId: "device-minted-session",
      tabId: "device-minted-tab",
      handoffToken: null,
    };
    const openTab = vi.fn(() => Promise.resolve(opened));
    const onOpened = vi.fn();
    const { result } = renderOpener({
      sessions: sessionsState({ openTab }),
      onOpened,
    });

    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });
    await waitFor(() => {
      expect(onOpened).toHaveBeenCalledTimes(1);
    });

    expect(openTab).toHaveBeenCalledWith(null, "about:blank");
    const ref = onOpened.mock.calls[0]?.[0] as LandingBrowserTabRef;
    expect(ref.kind).toBe("browser");
    expect(ref.hostId).toBe(HOST_ID);
    expect(ref.sessionId).toBe("device-minted-session");
    expect(ref.tabId).toBe("device-minted-tab");
    expect(ref.titleSource).toBe("default");
    // The default title falls back to the url while the page has no title.
    expect(ref.name).toBe("about:blank");
  });

  it("opens on the accepted remote desktop window and adds the ref it placed", async () => {
    const placed = {
      ok: true as const,
      placement: "placed" as const,
      sessionId: "window-minted-session",
      tabId: "window-minted-tab",
      handoffToken: null,
    };
    const openTab = vi.fn(() => Promise.reject(new Error("must not be used")));
    const openTabOnWindow = vi.fn(() => Promise.resolve(placed));
    const onOpened = vi.fn();
    const { result } = renderOpener({
      sessions: sessionsState({
        remoteDesktopAcceptance: {
          desktopWindowId: "win-1",
          accepted: true,
          refusalReason: null,
        },
        openTab,
        openTabOnWindow,
      }),
      onOpened,
    });

    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });
    await waitFor(() => {
      expect(onOpened).toHaveBeenCalledTimes(1);
    });

    expect(openTabOnWindow).toHaveBeenCalledWith(
      null,
      null,
      DEFAULT_BROWSER_TILE_URL,
      "win-1",
    );
    expect(openTab).not.toHaveBeenCalled();
    expect(onOpened).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "browser",
        hostId: HOST_ID,
        sessionId: "window-minted-session",
        tabId: "window-minted-tab",
      }),
      { placeholderInstanceId: null },
    );
  });

  // One mutation per device: the chord and the chooser share the mutation key,
  // so a second ask while one is in flight is dropped rather than opening a
  // second tab the user did not ask for.
  it("opens one tab per device even when asked twice in flight", async () => {
    let settle: ((identity: BrowserOpenedTab) => void) | null = null;
    const openTab = vi.fn(
      () =>
        new Promise<BrowserOpenedTab>((resolve) => {
          settle = resolve;
        }),
    );
    const onOpened = vi.fn();
    const { result } = renderOpener({
      sessions: sessionsState({ openTab }),
      onOpened,
    });

    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });
    await waitFor(() => {
      expect(result.current.isOpening).toBe(true);
    });
    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });
    expect(openTab).toHaveBeenCalledTimes(1);

    await act(async () => {
      settle?.({ sessionId: "session-1", tabId: "tab-1", handoffToken: null });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.isOpening).toBe(false);
    });
    expect(onOpened).toHaveBeenCalledTimes(1);
  });

  // The cap is re-checked inside the mutation and not only on the card: ⇧⌘B
  // never renders a disabled card, and the count can move between the render
  // that enabled one and the click on it.
  // The shared mutation scope holds this open behind a popup's on the same
  // device, and by the time it runs the popup may have taken the device's last
  // slot. The cap is read when the open RUNS, not from the render `open()` was
  // called in - otherwise a ninth open goes out for the device to refuse.
  it("re-reads the device's inventory when a queued open finally runs", async () => {
    const openTab = vi.fn(() =>
      Promise.resolve({ sessionId: "s", tabId: "t", handoffToken: null }),
    );
    const oneBelowCap = sessionsState({
      items: [independentSessionWith(LANDING_BROWSER_TAB_CAP - 1)],
      openTab,
    });
    const atCap = sessionsState({
      items: [independentSessionWith(LANDING_BROWSER_TAB_CAP)],
      openTab,
    });
    let releaseBlocker: () => void = () => undefined;
    const { result, rerender } = renderHook(
      (props: { readonly sessions: BrowserSessionsState }) => ({
        opener: useLandingBrowserOpenTab({
          hostId: HOST_ID,
          browserSessions: { [HOST_ID]: props.sessions },
          onOpened: () => undefined,
        }),
        // Stands in for the popup opener's mutation on the same device.
        blocker: useMutation({
          scope: { id: browserMutationKeys.openTabScope(HOST_ID) },
          mutationFn: () =>
            new Promise<void>((resolve) => {
              releaseBlocker = resolve;
            }),
        }),
      }),
      { wrapper: QueryWrapper, initialProps: { sessions: oneBelowCap } },
    );

    act(() => {
      result.current.blocker.mutate();
    });
    await waitFor(() => {
      expect(result.current.blocker.isPending).toBe(true);
    });
    act(() => {
      result.current.opener.open({ placeholderInstanceId: null });
    });
    // The popup lands while this open waits: the device is at the cap now.
    rerender({ sessions: atCap });
    act(() => {
      releaseBlocker();
    });

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(landingBrowserCapMessage());
    });
    expect(openTab).not.toHaveBeenCalled();
  });

  // The same wait, with the panel's target MOVED to another device by the time
  // the queued open runs. The open is for the device it was dispatched on, and
  // what it counts is that device's latest inventory - not the new target's,
  // which has room, and not a snapshot from the dispatch, which still had room.
  it("counts the dispatched device's latest inventory after the panel moved to another device", async () => {
    const openTab = vi.fn(() =>
      Promise.resolve({ sessionId: "s", tabId: "t", handoffToken: null }),
    );
    const otherOpenTab = vi.fn(() =>
      Promise.resolve({ sessionId: "s", tabId: "t", handoffToken: null }),
    );
    const oneBelowCap = sessionsState({
      items: [independentSessionWith(LANDING_BROWSER_TAB_CAP - 1)],
      openTab,
    });
    const atCap = sessionsState({
      items: [independentSessionWith(LANDING_BROWSER_TAB_CAP)],
      openTab,
    });
    const otherDevice = sessionsState({
      hostId: "host-b",
      openTab: otherOpenTab,
    });
    let releaseBlocker: () => void = () => undefined;
    const initialProps: {
      readonly hostId: string;
      readonly browserSessions: LandingBrowserSessionEntries;
    } = { hostId: HOST_ID, browserSessions: { [HOST_ID]: oneBelowCap } };
    const { result, rerender } = renderHook(
      (props: {
        readonly hostId: string;
        readonly browserSessions: LandingBrowserSessionEntries;
      }) => ({
        opener: useLandingBrowserOpenTab({
          hostId: props.hostId,
          browserSessions: props.browserSessions,
          onOpened: () => undefined,
        }),
        blocker: useMutation({
          scope: { id: browserMutationKeys.openTabScope(HOST_ID) },
          mutationFn: () =>
            new Promise<void>((resolve) => {
              releaseBlocker = resolve;
            }),
        }),
      }),
      { wrapper: QueryWrapper, initialProps },
    );

    act(() => {
      result.current.blocker.mutate();
    });
    await waitFor(() => {
      expect(result.current.blocker.isPending).toBe(true);
    });
    act(() => {
      result.current.opener.open({ placeholderInstanceId: null });
    });
    // While this open waits: the popup fills the first device, and the panel
    // moves on to a second one with room.
    rerender({
      hostId: "host-b",
      browserSessions: { [HOST_ID]: atCap, "host-b": otherDevice },
    });
    act(() => {
      releaseBlocker();
    });

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(landingBrowserCapMessage());
    });
    expect(openTab).not.toHaveBeenCalled();
    expect(otherOpenTab).not.toHaveBeenCalled();
  });

  it("sends nothing, and says nothing, for an open whose sign-in ended while the scope held it", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      const openTab = vi.fn(() =>
        Promise.resolve({ sessionId: "s", tabId: "t", handoffToken: null }),
      );
      let releaseBlocker: () => void = () => undefined;
      const { result } = renderHook(
        () => ({
          opener: useLandingBrowserOpenTab({
            hostId: HOST_ID,
            browserSessions: { [HOST_ID]: sessionsState({ openTab }) },
            onOpened: () => undefined,
          }),
          blocker: useMutation({
            scope: { id: browserMutationKeys.openTabScope(HOST_ID) },
            mutationFn: () =>
              new Promise<void>((resolve) => {
                releaseBlocker = resolve;
              }),
          }),
        }),
        { wrapper: QueryWrapper },
      );
      act(() => {
        result.current.blocker.mutate();
      });
      await waitFor(() => {
        expect(result.current.blocker.isPending).toBe(true);
      });
      act(() => {
        result.current.opener.open({ placeholderInstanceId: null });
      });

      await signIn.switchTo("user-b");
      act(() => {
        releaseBlocker();
      });
      await waitFor(() => {
        expect(result.current.opener.isOpening).toBe(false);
      });

      expect(openTab).not.toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
    } finally {
      signIn.dispose();
    }
  });

  it("refuses at the cap with the message the chooser's card carries", async () => {
    const openTab = vi.fn(() =>
      Promise.resolve({ sessionId: "s", tabId: "t", handoffToken: null }),
    );
    const { result } = renderOpener({
      sessions: sessionsState({
        items: [independentSessionWith(LANDING_BROWSER_TAB_CAP)],
        openTab,
      }),
      onOpened: vi.fn(),
    });

    expect(result.current.tabCount).toBe(LANDING_BROWSER_TAB_CAP);
    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(landingBrowserCapMessage());
    });
    expect(openTab).not.toHaveBeenCalled();
  });

  // The chooser's card is already unavailable while the count is `null`, so
  // this is the CHORD's gap: ⇧⌘B never renders that card, and a live stream
  // with no published inventory would otherwise sail past a cap check that has
  // nothing to compare against.
  it("refuses before the device has published an inventory, and says so", async () => {
    const openTab = vi.fn(() =>
      Promise.resolve({ sessionId: "s", tabId: "t", handoffToken: null }),
    );
    const { result } = renderOpener({
      sessions: sessionsState({ inventoryReady: false, openTab }),
      onOpened: vi.fn(),
    });

    expect(result.current.tabCount).toBe(null);
    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Browsers are not connected yet.",
      );
    });
    // Not the cap's sentence: the device is connecting, and nothing about the
    // cap is known yet.
    expect(mocks.toastError).not.toHaveBeenCalledWith(
      landingBrowserCapMessage(),
    );
    expect(openTab).not.toHaveBeenCalled();
  });

  // Two devices can be in flight at once - the panel's target host moves while
  // an open is unanswered - and the settle of ONE of them must not release the
  // other's latch. `useIsMutating` cannot cover the gap: it is rendered state,
  // so between the render that dispatched B and the render that publishes B's
  // pending count, the ref is the only guard standing.
  it("keeps a device's latch when a DIFFERENT device's open settles", async () => {
    const settles: Array<(identity: BrowserOpenedTab) => void> = [];
    /** Which device each ask actually went to, in order. */
    const asked: string[] = [];
    const hostRef = { current: "host-a" };
    const openTab = vi.fn(() => {
      asked.push(hostRef.current);
      return new Promise<BrowserOpenedTab>((resolve) => {
        settles.push(resolve);
      });
    });
    const { result, rerender } = renderHook(
      () =>
        useLandingBrowserOpenTab({
          hostId: hostRef.current,
          browserSessions: {
            "host-a": sessionsState({ openTab }),
            "host-b": sessionsState({ openTab }),
          },
          onOpened: vi.fn(),
        }),
      { wrapper: QueryWrapper },
    );

    // A is asked, and does not answer.
    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });
    await waitFor(() => {
      expect(asked).toEqual(["host-a"]);
    });

    // The panel's target moves to B while A is still out.
    hostRef.current = "host-b";
    rerender();
    // Captured from the render B is dispatched in, which is where a chord and
    // a card click both read their guard from. `isOpening` is `false` there:
    // nothing is pending on B's key yet.
    const openFromDispatchRender = result.current.open;

    await act(async () => {
      openFromDispatchRender({ placeholderInstanceId: null });
      // A answers while B is still out. A settle that clears the whole latch
      // rather than A's entry leaves B unguarded.
      settles[0]?.({
        sessionId: "session-a",
        tabId: "tab-a",
        handoffToken: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      openFromDispatchRender({ placeholderInstanceId: null });
    });

    // B answers, which is what RELEASES a duplicate rather than causing one:
    // both openers on a device share `openTabScope`, so a second mutation that
    // got past the guards is paused by the mutation cache and runs when the
    // first settles. The duplicate tab is deferred, not concurrent - so
    // asserting before this settle would pass with the bug in place.
    await act(async () => {
      settles[1]?.({
        sessionId: "session-b",
        tabId: "tab-b",
        handoffToken: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // One ask for B, not two: A's settle released A's latch and only A's.
    expect(asked).toEqual(["host-a", "host-b"]);
  });

  // The in-flight guard above is `useIsMutating`, which is RENDERED state:
  // both calls in one tick read the value from the render they were dispatched
  // in. The chord and a click on the chooser's card can land in the same tick.
  it("opens one tab when asked twice in the SAME tick", async () => {
    let settle: ((identity: BrowserOpenedTab) => void) | null = null;
    const openTab = vi.fn(
      () =>
        new Promise<BrowserOpenedTab>((resolve) => {
          settle = resolve;
        }),
    );
    const onOpened = vi.fn();
    const { result } = renderOpener({
      sessions: sessionsState({ openTab }),
      onOpened,
    });

    // Both calls run before any render or microtask - the same tick a chord
    // and a click can share - and the await only lets the winner's mutation
    // reach the device.
    await act(async () => {
      result.current.open({ placeholderInstanceId: null });
      result.current.open({ placeholderInstanceId: null });
      await Promise.resolve();
    });

    expect(openTab).toHaveBeenCalledTimes(1);
    await act(async () => {
      settle?.({ sessionId: "session-1", tabId: "tab-1", handoffToken: null });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Asserted AFTER the first settles, and on the device rather than on
    // `onOpened`. Both openers on a device share `openTabScope`, so a second
    // dispatch that got past the guards is PAUSED by the mutation cache and
    // released by this settle - the duplicate is deferred, not concurrent.
    // Counting before the settle, or waiting for `onOpened` to reach one,
    // passes with no latch at all.
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(onOpened).toHaveBeenCalledTimes(1);
  });

  // The latch is released when the mutation settles, so the NEXT ask opens.
  it("opens again once the device has answered", async () => {
    const openTab = vi.fn(() =>
      Promise.resolve({ sessionId: "s", tabId: "t", handoffToken: null }),
    );
    const onOpened = vi.fn();
    const { result } = renderOpener({
      sessions: sessionsState({ openTab }),
      onOpened,
    });

    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });
    await waitFor(() => {
      expect(onOpened).toHaveBeenCalledTimes(1);
    });
    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });
    await waitFor(() => {
      expect(openTab).toHaveBeenCalledTimes(2);
    });
  });

  it("refuses before the device's stream is live", async () => {
    const openTab = vi.fn(() =>
      Promise.resolve({ sessionId: "s", tabId: "t", handoffToken: null }),
    );
    const { result } = renderOpener({
      sessions: sessionsState({ lifecycle: "connecting", openTab }),
      onOpened: vi.fn(),
    });

    act(() => {
      result.current.open({ placeholderInstanceId: null });
    });

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Browsers are not connected yet.",
      );
    });
    expect(openTab).not.toHaveBeenCalled();
  });
});
