// Task panels try the sole host of their GUI chats and terminal agents
// before a caller default and the effective host. Composers skip the task
// default. Only useSurfaceHostPinWithDefault exposes resolvedFrom, so pass
// null there when checking the source without a caller default.
// Keep the real selection store and control task hosts, leases, attachment
// and the effective host at the hook boundary.
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";

const boundary = vi.hoisted(() => ({
  nodeHostIds: new Set<string>(),
  effectiveHostId: "effective-host" as string | null,
  leases: [] as HostLeaseSnapshot[],
  authorityAttached: false,
  heldEffects: null as Array<() => void> | null,
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useEffect: (
      effect: () => void | (() => void),
      dependencies: readonly unknown[] | undefined,
    ) =>
      react.useEffect(() => {
        if (boundary.heldEffects === null) return effect();
        boundary.heldEffects.push(effect);
      }, dependencies),
  };
});

vi.mock("@/hooks/epic/use-epic-node-host-ids", () => ({
  useEpicNodeHostIds: () => boundary.nodeHostIds,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => boundary.effectiveHostId,
  useDerivedEffectiveHostId: () => boundary.effectiveHostId,
}));
vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLeases: () => boundary.leases,
}));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => boundary.authorityAttached,
}));
// Import the resolver without a host-client provider.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

import {
  useSurfaceHostPin,
  useSurfaceHostPinWithDefault,
} from "@/hooks/host/use-surface-host-pin";
import {
  composerSurfaceKey,
  newConversationSurfaceKey,
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
  type SurfaceKind,
} from "@/stores/host/surface-host-selection-store";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  installedAccountPreferences,
  openDesktopPreferences,
} from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const TASK_PANEL_KINDS = [
  "git-diff",
  "file-tree",
  "new-terminal",
  "browsers",
] as const satisfies ReadonlyArray<SurfaceKind>;

function panelKey(kind: (typeof TASK_PANEL_KINDS)[number]): string {
  return tabSurfaceKey(kind, "tile-1");
}

function ready(hostId: string): HostLeaseSnapshot {
  return { hostId, status: "ready", dead: null };
}
function restartingExpected(hostId: string): HostLeaseSnapshot {
  return { hostId, status: "restarting-expected", dead: null };
}
function dead(hostId: string): HostLeaseSnapshot {
  return { hostId, status: "dead", dead: { reason: "offline" } };
}

function resetStore(): void {
  useSurfaceHostSelectionStore.getState().resetForTests();
}

beforeEach(() => {
  boundary.nodeHostIds = new Set();
  boundary.effectiveHostId = "effective-host";
  boundary.leases = [];
  boundary.authorityAttached = false;
  useSelectionAuthorityStore.getState().reset();
  resetStore();
});

afterEach(() => {
  boundary.heldEffects = null;
  cleanup();
  resetStore();
});

it("preserves B's stored pin when an effect from A's render runs after the switch", async () => {
  const main = await DesktopStateTestMain.create();
  const key = "traycer-gui-app:surface-host-selection";
  const surface = composerSurfaceKey(null);
  const accountA = { accountId: "alice", legacyEmail: "a@example.com" };
  const accountB = { accountId: "bob", legacyEmail: "b@example.com" };
  const setAccount = (account: typeof accountA): void => {
    main.setSignedIn(account.accountId, account.legacyEmail);
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: account.accountId,
        userName: account.accountId,
        email: account.legacyEmail,
      },
    });
  };
  let stop = (): void => undefined;
  try {
    setAccount(accountA);
    await openDesktopPreferences(main.bridge);
    for (const account of [accountA, accountB]) {
      await main.writeRecord(account.accountId, key, {
        version: 1,
        state: { selections: { [surface]: "shared-host" } },
      });
    }
    stop = startAccountPreferenceEdge({ onLaterEdge: () => undefined });
    await vi.waitFor(() =>
      expect(installedAccountPreferences()).toBe(accountA.accountId),
    );
    expect(useSurfaceHostSelectionStore.getState().selections[surface]).toBe(
      "shared-host",
    );
    boundary.authorityAttached = true;
    boundary.leases = [ready("account-a-other-host")];
    useSelectionAuthorityStore.setState({
      attached: true,
      leases: boundary.leases,
    });
    const heldEffects: Array<() => void> = [];
    boundary.heldEffects = heldEffects;
    const { rerender } = renderHook(() => useSurfaceHostPin(surface));
    expect(heldEffects).toHaveLength(1);
    boundary.heldEffects = null;
    boundary.leases = [ready("shared-host")];
    useSelectionAuthorityStore.setState({ leases: boundary.leases });
    act(() => setAccount(accountB));
    await act(() =>
      vi.waitFor(() =>
        expect(installedAccountPreferences()).toBe(accountB.accountId),
      ),
    );
    rerender();
    act(() => heldEffects.forEach((effect) => effect()));
    await main.flush();
    const reopened = await main.reopen();
    const b = await reopened.loadAccount({
      requestId: "read-b-pin-after-stale-effect",
      accountId: accountB.accountId,
      importReport: { kind: "failed" },
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => true,
    });
    expect(b?.records[key]?.value).toMatchObject({
      state: { selections: { [surface]: "shared-host" } },
    });
  } finally {
    cleanup();
    stop();
    useAuthStore.setState({ status: "signed-out", profile: null });
    await main.close();
  }
});

describe("task-default resolution", () => {
  it.each(TASK_PANEL_KINDS)(
    "defaults an unpinned %s panel to the task's sole agent host",
    (kind) => {
      boundary.nodeHostIds = new Set(["task-host"]);
      const { result } = renderHook(() =>
        useSurfaceHostPinWithDefault(panelKey(kind), null),
      );
      expect(result.current.resolvedHostId).toBe("task-host");
      expect(result.current.resolvedFrom).toBe("default");
      expect(result.current.isPinned).toBe(false);
    },
  );

  it("falls back to effective when the task has no agent hosts", () => {
    boundary.nodeHostIds = new Set();
    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(panelKey("git-diff"), null),
    );
    expect(result.current.resolvedHostId).toBe("effective-host");
    expect(result.current.resolvedFrom).toBe("effective");
  });

  it("falls back to effective when the task spans multiple agent hosts", () => {
    boundary.nodeHostIds = new Set(["host-a", "host-b"]);
    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(panelKey("file-tree"), null),
    );
    expect(result.current.resolvedHostId).toBe("effective-host");
    expect(result.current.resolvedFrom).toBe("effective");
  });

  it("precedes the caller's own default with a sole task host", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(panelKey("browsers"), "caller-host"),
    );
    expect(result.current.resolvedHostId).toBe("task-host");
    expect(result.current.resolvedFrom).toBe("default");
  });

  it("keeps the caller's own default when the task has zero or multiple agent hosts", () => {
    const surfaceKey = panelKey("browsers");
    for (const nodeHostIds of [new Set<string>(), new Set(["a", "b"])]) {
      boundary.nodeHostIds = nodeHostIds;
      const { result, unmount } = renderHook(() =>
        useSurfaceHostPinWithDefault(surfaceKey, "caller-host"),
      );
      expect(result.current.resolvedHostId).toBe("caller-host");
      unmount();
    }
  });

  it("never applies a task default to the composer or new-conversation pin", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    const composerResult = renderHook(() =>
      useSurfaceHostPin(composerSurfaceKey(null)),
    ).result.current;
    expect(composerResult.resolvedHostId).toBe("effective-host");

    const conversationResult = renderHook(() =>
      useSurfaceHostPinWithDefault(
        newConversationSurfaceKey("epic-1"),
        "epic-host",
      ),
    ).result.current;
    expect(conversationResult.resolvedHostId).toBe("epic-host");
  });

  it("never persists the derived task default as a pin", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    const surfaceKey = panelKey("new-terminal");
    renderHook(() => useSurfaceHostPin(surfaceKey));
    expect(
      useSurfaceHostSelectionStore.getState().selections[surfaceKey],
    ).toBeUndefined();
  });
});

// The task and caller defaults each have to pass the same lease check.
describe("the four-tier chain (pin, task default, caller default, effective)", () => {
  it("falls from a dead sole task host through to a live caller default", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    boundary.leases = [dead("task-host"), ready("caller-host")];
    boundary.authorityAttached = true;
    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(panelKey("browsers"), "caller-host"),
    );
    expect(result.current.resolvedHostId).toBe("caller-host");
    expect(result.current.resolvedFrom).toBe("default");
    expect(result.current.followingHostId).toBe("caller-host");
  });

  it("falls from a sole task host absent from a known fleet through to a live caller default", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    // Once the fleet is known, a missing host counts as dead.
    boundary.leases = [ready("caller-host")];
    boundary.authorityAttached = true;
    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(panelKey("browsers"), "caller-host"),
    );
    expect(result.current.resolvedHostId).toBe("caller-host");
    expect(result.current.resolvedFrom).toBe("default");
    expect(result.current.followingHostId).toBe("caller-host");
  });

  it("falls from a dead task host AND a dead caller default all the way to effective", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    boundary.leases = [dead("task-host"), dead("caller-host")];
    boundary.authorityAttached = true;
    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(panelKey("browsers"), "caller-host"),
    );
    expect(result.current.resolvedHostId).toBe("effective-host");
    expect(result.current.resolvedFrom).toBe("effective");
    expect(result.current.followingHostId).toBe("effective-host");
  });
});

describe("pin precedence over the task default and effective", () => {
  it("honors an explicit pin over a sole task host, and reports the task host as `followingHostId`", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    boundary.leases = [ready("task-host"), ready("pinned-host")];
    boundary.authorityAttached = true;
    const surfaceKey = panelKey("file-tree");
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(surfaceKey, "pinned-host");
    });

    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(surfaceKey, null),
    );
    expect(result.current.resolvedHostId).toBe("pinned-host");
    expect(result.current.resolvedFrom).toBe("pin");
    // What unpinning would move to - the task default, not `effective`.
    expect(result.current.followingHostId).toBe("task-host");
  });

  it("falls through a dead task host to effective, honoring the same lease rule as a pin", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    boundary.leases = [dead("task-host")];
    boundary.authorityAttached = true;
    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(panelKey("git-diff"), null),
    );
    expect(result.current.resolvedHostId).toBe("effective-host");
    expect(result.current.resolvedFrom).toBe("effective");
  });

  it("holds a task default through an expected restart, exactly as a pin does", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    boundary.leases = [restartingExpected("task-host")];
    boundary.authorityAttached = true;
    const { result } = renderHook(() =>
      useSurfaceHostPinWithDefault(panelKey("browsers"), null),
    );
    expect(result.current.resolvedHostId).toBe("task-host");
    expect(result.current.resolvedFrom).toBe("default");
  });

  it("holds an explicit pin through an expected restart", () => {
    boundary.leases = [restartingExpected("pinned-host")];
    boundary.authorityAttached = true;
    const surfaceKey = panelKey("git-diff");
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(surfaceKey, "pinned-host");
    });
    const { result } = renderHook(() => useSurfaceHostPin(surfaceKey));
    expect(result.current.resolvedHostId).toBe("pinned-host");
  });
});

describe("recovery and deregistration", () => {
  it("resolves a live read using the same account-scoped membership as render", () => {
    const previous = useAuthStore.getState();
    const surfaceKey = composerSurfaceKey(null);
    try {
      useAuthStore.setState({
        status: "signed-in",
        profile: { userId: "alice", userName: "alice", email: "a@example.com" },
      });
      boundary.heldEffects = [];
      boundary.authorityAttached = true;
      boundary.leases = [ready("pinned-host")];
      useSelectionAuthorityStore.setState({
        attached: true,
        leases: boundary.leases,
        servingPeer: { kind: "computer", hostId: "effective-host" },
        fleetMembership: {
          accountId: "bob",
          complete: true,
          hostIds: ["pinned-host"],
        },
      });
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(surfaceKey, "pinned-host");
      const { result } = renderHook(() => useSurfaceHostPin(surfaceKey));
      expect(result.current.resolvedHostId).toBe("effective-host");
      expect(result.current.readResolvedHostId()).toBe("effective-host");

      const readBeforeRender = result.current.readResolvedHostId;
      act(() => {
        useSelectionAuthorityStore.setState({
          fleetMembership: {
            accountId: "alice",
            complete: true,
            hostIds: ["pinned-host"],
          },
        });
        expect(readBeforeRender()).toBe("pinned-host");
      });
      expect(result.current.resolvedHostId).toBe("pinned-host");
      expect(result.current.readResolvedHostId()).toBe("pinned-host");
    } finally {
      cleanup();
      boundary.heldEffects = null;
      useAuthStore.setState({
        status: previous.status,
        profile: previous.profile,
      });
    }
  });

  it("follows a live host during partial discovery and returns to the saved Files pin when its lease arrives", () => {
    const surfaceKey = panelKey("file-tree");
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(surfaceKey, "pinned-host");
    boundary.leases = [ready("effective-host")];
    boundary.authorityAttached = true;
    useSelectionAuthorityStore.setState({
      attached: true,
      leases: boundary.leases,
      fleetMembership: { complete: false, hostIds: ["effective-host"] },
    });

    const { result, rerender } = renderHook(() =>
      useSurfaceHostPin(surfaceKey),
    );
    expect(result.current).toMatchObject({
      resolvedHostId: "effective-host",
      honoredSelection: null,
    });

    act(() => {
      useSelectionAuthorityStore.setState({
        fleetMembership: {
          complete: true,
          hostIds: ["effective-host", "pinned-host"],
        },
      });
    });
    expect(result.current.resolvedHostId).toBe("effective-host");

    boundary.leases = [...boundary.leases, ready("pinned-host")];
    useSelectionAuthorityStore.setState({ leases: boundary.leases });
    rerender();
    expect(result.current).toMatchObject({
      resolvedHostId: "pinned-host",
      honoredSelection: "pinned-host",
    });
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      "pinned-host",
    );
  });

  it("returns to a dead-then-revived pin with no user action, and never cleared it by death", () => {
    const surfaceKey = panelKey("file-tree");
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(surfaceKey, "pinned-host");
    });
    boundary.leases = [dead("pinned-host")];
    boundary.authorityAttached = true;

    const { result, rerender } = renderHook(() =>
      useSurfaceHostPin(surfaceKey),
    );
    expect(result.current.resolvedHostId).toBe("effective-host");
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      "pinned-host",
    );

    boundary.leases = [ready("pinned-host")];
    rerender();
    expect(result.current.resolvedHostId).toBe("pinned-host");
  });

  it("falls a dead pin through to a live task host, not merely effective, then revives to the pin", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    const surfaceKey = panelKey("file-tree");
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(surfaceKey, "pinned-host");
    });
    boundary.leases = [dead("pinned-host"), ready("task-host")];
    boundary.authorityAttached = true;

    const { result, rerender } = renderHook(() =>
      useSurfaceHostPinWithDefault(surfaceKey, null),
    );
    // Deposing a pin must still give the live task host priority.
    expect(result.current.resolvedHostId).toBe("task-host");
    expect(result.current.resolvedFrom).toBe("default");
    expect(result.current.followingHostId).toBe("task-host");
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      "pinned-host",
    );

    boundary.leases = [ready("pinned-host"), ready("task-host")];
    rerender();
    expect(result.current.resolvedHostId).toBe("pinned-host");
    expect(result.current.resolvedFrom).toBe("pin");
  });

  it("clears a pin whose host left the fleet, and does not resurrect it on the next render", () => {
    const surfaceKey = panelKey("git-diff");
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(surfaceKey, "gone-host");
    });
    boundary.leases = [ready("effective-host")];
    boundary.authorityAttached = true;
    useSelectionAuthorityStore.setState({
      attached: true,
      leases: boundary.leases,
    });

    const { result, rerender } = renderHook(() =>
      useSurfaceHostPin(surfaceKey),
    );
    expect(
      useSurfaceHostSelectionStore.getState().selections[surfaceKey],
    ).toBeUndefined();
    expect(result.current.resolvedHostId).toBe("effective-host");

    rerender();
    expect(result.current.isPinned).toBe(false);
  });

  it("does not clear a pin before the fleet has spoken (authority not yet attached)", () => {
    const surfaceKey = panelKey("git-diff");
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(surfaceKey, "pinned-host");
    });
    boundary.authorityAttached = false;
    boundary.leases = [];

    renderHook(() => useSurfaceHostPin(surfaceKey));
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      "pinned-host",
    );
  });
});

describe("reactivity", () => {
  it("re-resolves as the task's agent hosts change across renders", () => {
    const surfaceKey = panelKey("file-tree");
    boundary.nodeHostIds = new Set(["host-a"]);
    const { result, rerender } = renderHook(() =>
      useSurfaceHostPin(surfaceKey),
    );
    expect(result.current.resolvedHostId).toBe("host-a");

    boundary.nodeHostIds = new Set(["host-a", "host-b"]);
    rerender();
    expect(result.current.resolvedHostId).toBe("effective-host");

    boundary.nodeHostIds = new Set(["host-b"]);
    rerender();
    expect(result.current.resolvedHostId).toBe("host-b");
  });

  it("latches to the task default only when the surface asks, never implicitly", () => {
    boundary.nodeHostIds = new Set(["task-host"]);
    const surfaceKey = panelKey("new-terminal");
    const { result } = renderHook(() => useSurfaceHostPin(surfaceKey));
    expect(
      useSurfaceHostSelectionStore.getState().selections[surfaceKey],
    ).toBeUndefined();

    act(() => result.current.latchOnFirstUse());
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      "task-host",
    );
  });
});
