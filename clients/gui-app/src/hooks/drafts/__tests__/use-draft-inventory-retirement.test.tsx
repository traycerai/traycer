import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setMobileApp } from "@/lib/mobile-app";
import type {
  LandingDraftRetirementSnapshot,
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";
import { useDraftInventory } from "@/hooks/drafts/use-draft-inventory";
import {
  allocateLandingDraftId,
  desktopLandingDraftPresentation,
  installDesktopLandingSends,
} from "@/lib/persist/landing-sends-port";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  landingDraftPresentation,
  landingDraftMayRestore,
  pendingLandingDraftDeletesForHost,
} from "@/lib/drafts/landing-draft-retirement";
import {
  landingDraftOpenHere,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useHeaderTabs } from "@/stores/tabs/use-header-tabs";

afterEach(() => setMobileApp(false));

it("presents 40 draft rows and the one open draft's header tab from pushed retirement state without synchronous checks", () => {
  setMobileApp(true);
  const store = useLandingDraftStore.getState();
  // `saved-0` is created last, so it is the one open draft on the phone.
  const draftIds = Array.from(
    { length: 40 },
    (_, index) => `saved-${39 - index}`,
  );
  const content = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Saved text" }] },
    ],
  };
  for (const id of draftIds) {
    store.createDraftWithId(id, null);
    store.setDraftContent(id, content, null);
  }
  // The other 39 are closed on this device and listed only in the inventory.
  useTabsStore.setState({
    stripOrder: useLandingDraftStore
      .getState()
      .drafts.filter(landingDraftOpenHere)
      .map(({ id }) => ({ kind: "draft", id })),
  });
  let snapshot: LandingDraftRetirementSnapshot = {
    revision: 1,
    retiredIds: [],
  };
  const notices = new Set<(next: LandingDraftRetirementSnapshot) => void>();
  const publish = (next: LandingDraftRetirementSnapshot): void => {
    for (const listener of notices) listener(next);
  };
  const call = vi.fn((request: LandingSendsRequest): LandingSendsResponse => {
    if (request.kind === "retirement-view") {
      publish(snapshot);
      return {
        kind: "retirement-view",
        deliveries: null,
        snapshot: { revision: 1, retiredIds: ["saved-0"] },
      };
    }
    if (request.kind === "check-draft")
      return snapshot.retiredIds === null
        ? { kind: "unavailable", reason: "held" }
        : {
            kind: "draft-checked",
            delivered: snapshot.retiredIds.includes(request.draftId),
          };
    return { kind: "unavailable", reason: "fixture only serves retirement" };
  });
  installDesktopLandingSends({
    call,
    onChange: () => ({ dispose: () => undefined }),
    onRetirementsChange: (listener) => {
      notices.add(listener);
      return {
        dispose: () => {
          notices.delete(listener);
        },
      };
    },
  });
  call.mockClear();

  const initialProps: { activeDraftId: string | null } = {
    activeDraftId: null,
  };
  const mounted = renderHook(
    ({ activeDraftId }: { activeDraftId: string | null }) => ({
      inventory: useDraftInventory(
        { surface: "landing", activeDraftId },
        "current",
      ),
      tabs: useHeaderTabs(),
    }),
    { initialProps },
  );
  const counts = () => [
    mounted.result.current.inventory.length,
    mounted.result.current.tabs.length,
  ];
  expect(counts()).toEqual([40, 1]);
  mounted.rerender({ activeDraftId: "saved-2" });
  expect(counts()).toEqual([39, 1]);
  const update = vi.fn(() => Promise.resolve());
  setLandingDraftDesktopProjectionBridge({
    update,
    flush: () => Promise.resolve(),
    dispose: () => undefined,
  });
  try {
    act(() =>
      store.setDraftContent("saved-3", { type: "doc", content: [] }, null),
    );
    expect(update).toHaveBeenCalled();
  } finally {
    setLandingDraftDesktopProjectionBridge(null);
  }
  expect(counts()).toEqual([38, 1]);
  expect(call).not.toHaveBeenCalled();

  // The renderer can be one delivery behind. An action still asks main.
  snapshot = { revision: 3, retiredIds: ["saved-0"] };
  expect(landingDraftMayRestore("saved-0")).toBe(false);
  expect(call).toHaveBeenCalledWith({
    kind: "check-draft",
    draftId: "saved-0",
  });
  call.mockClear();
  act(() => publish(snapshot));
  expect(counts()).toEqual([37, 0]);
  act(() => {
    snapshot = { revision: 4, retiredIds: null };
    publish(snapshot);
    publish({ revision: 2, retiredIds: [] });
  });
  expect(counts()).toEqual([0, 0]);
  expect(useLandingDraftStore.getState().drafts).toHaveLength(40);
  act(() => {
    snapshot = { revision: 5, retiredIds: ["saved-0"] };
    publish(snapshot);
  });
  expect(counts()).toEqual([37, 0]);
  expect(call).not.toHaveBeenCalled();
});

it("keeps a fresh draft allowed when a queued ready view predates its held allocation", () => {
  const notices = new Set<(next: LandingDraftRetirementSnapshot) => void>();
  installDesktopLandingSends({
    call: (request) => {
      if (request.kind === "retirement-view")
        return {
          kind: "retirement-view",
          deliveries: null,
          snapshot: { revision: 1, retiredIds: [] },
        };
      if (request.kind === "allocate-draft")
        return { kind: "draft-allocated", draftId: "fresh", heldRevision: 3 };
      return { kind: "unavailable", reason: "fixture" };
    },
    onChange: () => ({ dispose: () => undefined }),
    onRetirementsChange: (listener) => {
      notices.add(listener);
      return {
        dispose: () => {
          notices.delete(listener);
        },
      };
    },
  });
  const fresh = allocateLandingDraftId();
  for (const listener of notices)
    listener({ revision: 2, retiredIds: ["older"] });
  for (const listener of notices) listener({ revision: 3, retiredIds: null });
  expect(desktopLandingDraftPresentation(fresh, undefined)).toBe("allowed");
  for (const listener of notices)
    listener({
      revision: 4,
      retiredIds: null,
      heldSinceRevision: 3,
      pendingIds: ["older"],
    });
  expect(desktopLandingDraftPresentation(fresh, undefined)).toBe("allowed");
  for (const listener of notices) listener({ revision: 5, retiredIds: [] });
  for (const listener of notices) listener({ revision: 6, retiredIds: null });
  expect(desktopLandingDraftPresentation(fresh, undefined)).toBe("unavailable");
});

it("holds a legacy retirement while main cannot save it", async () => {
  vi.useFakeTimers();
  const draftId = "legacy-receipt";
  const key = `${persistKey(STORE_KEYS.landingDraftRetirement)}:${draftId}`;
  localStorage.setItem(
    key,
    JSON.stringify({
      hostId: "legacy-host",
      pendingDelete: true,
      ownerResolved: true,
    }),
  );
  let retired = false;
  const notices = new Set<(next: LandingDraftRetirementSnapshot) => void>();
  const call = vi.fn((request: LandingSendsRequest): LandingSendsResponse => {
    if (request.kind === "retirement-view") {
      return {
        kind: "retirement-view",
        deliveries: null,
        snapshot: { revision: 1, retiredIds: [], pendingIds: [draftId] },
      };
    }
    if (request.kind === "check-draft")
      return { kind: "draft-checked", delivered: retired };
    return { kind: "unavailable", reason: "retirement could not save" };
  });
  try {
    await act(async () => {
      installDesktopLandingSends({
        call,
        onChange: () => ({ dispose: () => undefined }),
        onRetirementsChange: (listener) => {
          notices.add(listener);
          return {
            dispose: () => {
              notices.delete(listener);
            },
          };
        },
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "retire-draft", draftId }),
    );
    expect(landingDraftPresentation(draftId, undefined)).toBe("unavailable");
    expect(landingDraftMayRestore(draftId)).toBe(false);
    expect(pendingLandingDraftDeletesForHost("legacy-host")).toEqual([]);
    call.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "retire-draft", draftId }),
    );
    retired = true;
    for (const listener of notices)
      listener({ revision: 2, retiredIds: [draftId] });
    expect(landingDraftPresentation(draftId, undefined)).toBe("retired");
    expect(pendingLandingDraftDeletesForHost("legacy-host")).toEqual([
      { draftId, retract: false },
    ]);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
  } finally {
    localStorage.removeItem(key);
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it("holds a legacy draft when its retirement request fails to reach main at bootstrap", () => {
  const draftId = "bootstrap-legacy";
  const key = `${persistKey(STORE_KEYS.landingDraftRetirement)}:${draftId}`;
  localStorage.setItem(
    key,
    JSON.stringify({
      hostId: "legacy-host",
      pendingDelete: true,
      ownerResolved: true,
    }),
  );
  try {
    installDesktopLandingSends({
      call: (request) => {
        if (request.kind === "retire-draft")
          throw new Error("retirement IPC did not answer");
        if (request.kind === "retirement-view")
          return {
            kind: "retirement-view",
            deliveries: null,
            snapshot: { revision: 1, retiredIds: [] },
          };
        if (request.kind === "check-draft")
          return { kind: "draft-checked", delivered: false };
        return { kind: "unavailable", reason: "fixture" };
      },
      onChange: () => ({ dispose: () => undefined }),
      onRetirementsChange: () => ({ dispose: () => undefined }),
    });
    expect(landingDraftMayRestore(draftId)).toBe(false);
    expect(landingDraftPresentation(draftId, undefined)).toBe("unavailable");
  } finally {
    localStorage.removeItem(key);
  }
});
