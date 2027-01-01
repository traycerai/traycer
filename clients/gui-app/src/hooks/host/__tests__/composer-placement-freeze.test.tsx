import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerPlacement } from "@/hooks/host/use-composer-placement";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * A composer's SUBMIT client must be frozen to the resolved host, while
 * its READ client stays mutable.
 *
 * The bug this guards is invisible to any single-RPC test. A following
 * composer's read client is the app-wide one, which rebinds IN PLACE - the
 * object identity never changes - so a terminal-agent submit
 * (`epic.create` → `agent.tui.prepareLaunch` → `epic.createTuiAgent`, awaiting
 * between each) can create the epic on host A and then run every later step on
 * host B, with nothing in the chain able to notice. Freezing is what makes the
 * chain provably single-host; these assert the two clients are resolved from
 * DIFFERENT sources, which is the whole mechanism.
 */

// The composer key is now the BROWSER TAB's identity, not the literal
// `"browser"` every tab used to share. Pinned to a known id here so the key
// this suite asserts against is the one the hook actually builds.
vi.mock("@/lib/composer/new-bot-account-facts", async (importOriginal) =>
  (await import("./new-task-host-seams")).newAccountFactsModule(
    await importOriginal(),
  ),
);
vi.mock("@/hooks/host/use-new-bot-host", async () =>
  (await import("./new-task-host-seams")).newBotHostModule(),
);
vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => "tab-test",
  generateBrowserTabId: () => "page-test",
  // See `composer-surface-pin.test.tsx` - the hook subscribes, so a wholesale
  // mock must carry this export even when the id never moves.
  subscribeBrowserTabId: () => () => {},
}));

const COMPOSER_KEY = composerSurfaceKey("tab-test");

const mocks = vi.hoisted(() => ({
  effectiveHostId: { current: "host-effective" },
  /** Every host id `useHostClientForHostId` was asked to resolve, in order. */
  resolvedFor: [] as (string | null)[],
}));

// Tagged per requested id so a test can tell WHICH id each client came from -
// the distinction the whole finding turns on.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    mocks.resolvedFor.push(hostId);
    return { getActiveHostId: () => hostId ?? "app-wide-mutable" };
  },
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mocks.effectiveHostId.current,
  useDerivedEffectiveHostId: () => mocks.effectiveHostId.current,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "host-effective",
        label: "Studio Mac",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "0.0.0-test",
        transportDialability: "dialable",
      },
    ],
  }),
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({
    status: "reachable",
    hostLabel: "Studio Mac",
    unavailability: null,
  }),
  useRemoteSessionPollReadiness: () => true,
}));

beforeEach(() => {
  useSurfaceHostSelectionStore.getState().resetForTests();
  // Back to DETACHED (the store's own default) so a fleet published by one
  // test can't leak into the next - most existing cases here rely on an
  // unattached/empty fleet to keep `isSurfacePinDeposed` a no-op.
  useSelectionAuthorityStore.getState().reset();
  mocks.effectiveHostId.current = "host-effective";
  mocks.resolvedFor = [];
});

afterEach(() => {
  // This suite never captures `unmount`, so a still-mounted tree from an
  // earlier test would otherwise keep observing later store writes below and
  // re-render, adding unrelated `useHostClientForHostId` calls to the shared
  // `mocks.resolvedFor` this file uses as an oracle.
  cleanup();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useSelectionAuthorityStore.getState().reset();
});

describe("composer placement freezes its submit client", () => {
  it("resolves the READ client from the pin and the SUBMIT client from the resolution", () => {
    // Following means the serving computer answered the order for a new task.
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: "host-effective",
      effectiveHostId: "host-effective",
      servingPeer: { kind: "computer", hostId: "host-effective" },
      noPeerPresentation: null,
      leases: [{ hostId: "host-effective", status: "ready", dead: null }],
      selectionRevision: 1,
    });
    const { result } = renderHook(() => useComposerPlacement(null, null));

    // Following: `selection` is null, so the read client is the mutable
    // app-wide one - correct, because reads SHOULD re-point on a failover.
    expect(result.current.target.client?.getActiveHostId()).toBe(
      "app-wide-mutable",
    );
    // ...while the submit client names the resolved host explicitly, which is
    // what `useHostClientForHostId` turns into a pinned, non-rebinding
    // requester in production.
    expect(result.current.submitTarget.client?.getActiveHostId()).toBe(
      "host-effective",
    );
    expect(mocks.resolvedFor).toEqual([null, "host-effective"]);
  });

  it("keeps both clients on the pin's host once pinned", () => {
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(COMPOSER_KEY, "host-pinned");
    const { result } = renderHook(() => useComposerPlacement(null, null));

    expect(result.current.target.client?.getActiveHostId()).toBe("host-pinned");
    expect(result.current.submitTarget.client?.getActiveHostId()).toBe(
      "host-pinned",
    );
  });

  it("lets an override host outrank the pin for both clients", () => {
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(COMPOSER_KEY, "host-pinned");
    const { result } = renderHook(() => useComposerPlacement("host-row", null));

    expect(result.current.target.resolvedHostId).toBe("host-row");
    expect(result.current.submitTarget.client?.getActiveHostId()).toBe(
      "host-row",
    );
    // A caller-supplied host is a pin for placement purposes, so a dead one is
    // refusable rather than silently substituted.
    expect(result.current.target.isPinned).toBe(true);
  });

  it("carries every other placement field through to the submit target", () => {
    const { result } = renderHook(() => useComposerPlacement(null, null));
    const { client: _readClient, ...readRest } = result.current.target;
    const { client: _submitClient, ...submitRest } =
      result.current.submitTarget;

    // The two targets must differ in EXACTLY one field. If they drift apart on
    // `hostLabel` or `namedHostDead`, a refusal would name a different device
    // than the one it refused for.
    expect(submitRest).toEqual(readRest);
  });

  it("keeps both clients on a picked host that died, and marks it dead", () => {
    // Reads and creates must not part: neither may move to the live host
    // while the chip names the picked one.
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(COMPOSER_KEY, "host-a");
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: "host-a",
      effectiveHostId: "host-b",
      servingPeer: { kind: "computer", hostId: "host-b" },
      noPeerPresentation: null,
      leases: [
        { hostId: "host-a", status: "dead", dead: { reason: "offline" } },
        { hostId: "host-b", status: "ready", dead: null },
      ],
      selectionRevision: 1,
    });
    mocks.effectiveHostId.current = "host-b";

    const { result } = renderHook(() => useComposerPlacement(null, null));

    expect(result.current.pin.honoredSelection).toBe("host-a");
    expect(result.current.target.client?.getActiveHostId()).toBe("host-a");
    expect(result.current.submitTarget.client?.getActiveHostId()).toBe(
      "host-a",
    );
    expect(result.current.submitTarget.namedHostDead).toBe(true);
    expect(mocks.resolvedFor).toEqual(["host-a", "host-a"]);
  });
});
