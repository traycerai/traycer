import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRefreshMovedHostOwnership } from "@/hooks/auth/use-host-ownership";
import { authQueryKeys } from "@/lib/query-keys";
import { scopedPersistKey } from "@/lib/persist/keys";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  beginMove,
  claimDisposition,
  updateMove,
  useMoveActivities,
  useMoveActivityBridge,
  useMovingHost,
  type MoveActivity,
} from "../move-activity";

function press(): MoveActivity {
  return {
    userId: "viewer",
    attemptId: crypto.randomUUID(),
    hostId: "mac",
    hostName: "Atlas",
    direction: "local_to_personal",
    sourceEnvironmentId: null,
    targetEnvironmentId: "personal",
    destinationKind: "personal",
    commitGeneration: 2,
    acceptanceId: null,
    committed: false,
    stopped: false,
    lastAnswer: Date.now(),
  };
}

function mount() {
  return renderHook(() => {
    useMoveActivityBridge("viewer");
    return useMovingHost("mac");
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "Viewer" },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useMoveActivities.setState(new Map(), true);
  window.localStorage.clear();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

it("keeps identical replies alive beyond a minute and expires exactly a minute after the last one", () => {
  const view = mount();
  const entry = press();
  act(() => beginMove(entry));
  for (const delay of [52_000, 52_000]) {
    act(() => {
      vi.advanceTimersByTime(delay);
      updateMove(entry.attemptId, { lastAnswer: Date.now() });
    });
  }
  act(() => {
    vi.advanceTimersByTime(59_999);
  });
  expect(view.result.current).toBe(entry.attemptId);
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(view.result.current).toBeNull();
});

it("restores an abandoned press with the original deadline and rejects late callbacks after expiry", () => {
  const entry = press();
  beginMove(entry);
  vi.advanceTimersByTime(40_000);
  useMoveActivities.setState(new Map(), true);
  const view = mount();
  expect(view.result.current).toBe(entry.attemptId);
  act(() => {
    vi.advanceTimersByTime(20_000);
  });
  const newer = press();
  act(() => {
    beginMove(newer);
    updateMove(entry.attemptId, { committed: true });
  });
  expect(view.result.current).toBe(newer.attemptId);
  expect(useMoveActivities.getState().size).toBe(1);
});

it("recognizes only the moved generation on a claim cover after placement", () => {
  const entry = {
    ...press(),
    direction: "team_to_personal",
    sourceEnvironmentId: "team",
  } as const;
  const claim = {
    hostId: entry.hostId,
    computerName: entry.hostName,
    claimantName: "Sam",
    claimedAt: new Date().toISOString(),
    endedGeneration: 2,
  };
  beginMove(entry);
  updateMove(entry.attemptId, { committed: true, commitGeneration: 3 });
  updateMove(entry.attemptId, null);
  expect(claimDisposition(entry.userId, "team", claim)).toBe("own");
  expect(
    claimDisposition(entry.userId, "team", { ...claim, endedGeneration: 3 }),
  ).toBe("tell");
  expect(claimDisposition("other", "team", claim)).toBe("tell");
});

it("releases the claim on silence and ignores the old acceptance after another press", () => {
  const view = mount();
  const entry: MoveActivity = {
    ...press(),
    direction: "team_to_personal",
    sourceEnvironmentId: "team",
    acceptanceId: "first",
  };
  const disposition = () =>
    claimDisposition(entry.userId, "team", {
      hostId: entry.hostId,
      computerName: entry.hostName,
      claimantName: "Sam",
      claimedAt: new Date().toISOString(),
      endedGeneration: 1,
    });
  act(() => beginMove(entry));
  expect(disposition()).toBe("defer");
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(view.result.current).toBeNull();
  expect(disposition()).toBe("tell");
  act(() => updateMove(entry.attemptId, { lastAnswer: Date.now() }));
  expect(view.result.current).toBe(entry.attemptId);
  expect(disposition()).toBe("tell");
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  const later = press();
  act(() => {
    beginMove(later);
    updateMove(entry.attemptId, { committed: true, lastAnswer: Date.now() });
  });
  expect(view.result.current).toBe(later.attemptId);
  expect(useMoveActivities.getState().has(entry.attemptId)).toBe(false);
  expect(disposition()).toBe("tell");
});

it("rereads the live sibling record instead of playing back a stale storage event", () => {
  const view = mount();
  const entry = press();
  act(() => beginMove(entry));
  const key = Object.keys(window.localStorage).find((item) =>
    item.endsWith(entry.attemptId),
  );
  if (!key) throw new Error("missing move record");
  const newValue = window.localStorage.getItem(key);
  window.localStorage.removeItem(key);
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
  });
  expect(view.result.current).toBeNull();
});

function siblingDispatch() {
  const entry = { ...press(), acceptanceId: crypto.randomUUID() };
  const key = scopedPersistKey(
    "moving",
    encodeURIComponent(entry.userId),
    entry.attemptId,
  );
  const progress = key + ":progress";
  const notify = (name: string, newValue: string | null) => {
    window.dispatchEvent(new StorageEvent("storage", { key: name, newValue }));
  };
  window.localStorage.setItem(
    key,
    JSON.stringify({ ...entry, acceptanceId: null }),
  );
  window.localStorage.setItem(progress, JSON.stringify(entry));
  act(() => notify(progress, JSON.stringify(entry)));
  expect(useMoveActivities.getState().get(entry.attemptId)?.committed).toBe(
    false,
  );
  const accepted = JSON.stringify({ ...entry, committed: true });
  window.localStorage.setItem(progress, accepted);
  return { entry, key, progress, accepted, notify };
}

it("preserves the local stop when older progress arrives from a sibling", () => {
  const view = mount();
  const { entry, progress, notify } = siblingDispatch();
  act(() =>
    updateMove(entry.attemptId, {
      stopped: true,
      lastAnswer: entry.lastAnswer + 1,
    }),
  );
  const older = JSON.stringify(entry);
  window.localStorage.setItem(progress, older);
  act(() => notify(progress, older));
  expect(view.result.current).toBeNull();
  expect(useMoveActivities.getState().get(entry.attemptId)?.stopped).toBe(true);
});

it("publishes this window's verdict before the delayed event and retires its owner exactly once", () => {
  const client = new QueryClient();
  const view = renderHook(
    () => {
      useMoveActivityBridge("viewer");
      useRefreshMovedHostOwnership("viewer");
    },
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const { entry, key, progress, accepted, notify } = siblingDispatch();
  const owner = authQueryKeys.hostOwnership({}, entry.userId, entry.hostId);
  client.setQueryData(owner, { owner: "old" });
  const notifyOwner = vi.spyOn(client, "resetQueries");
  const writes = vi.spyOn(Storage.prototype, "setItem");
  const observe = vi.fn();
  const unsubscribe = useMoveActivities.subscribe(observe);
  try {
    act(() => updateMove(entry.attemptId, { committed: true }));
    expect(useMoveActivities.getState().get(entry.attemptId)?.committed).toBe(
      true,
    );
    act(() => updateMove(entry.attemptId, { committed: true }));
    expect(observe).toHaveBeenCalledTimes(1);
    expect(writes).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(progress)).toBe(accepted);
    act(() => updateMove(entry.attemptId, null));
    expect(client.getQueryData(owner)).toBeUndefined();
    act(() => {
      notify(progress, accepted);
      notify(key, null);
    });
    expect(notifyOwner).toHaveBeenCalledTimes(1);
    expect(useMoveActivities.getState().has(entry.attemptId)).toBe(false);
  } finally {
    unsubscribe();
    writes.mockRestore();
    view.unmount();
    client.clear();
  }
});

it("keeps observing a sibling's dispatch when both storage keys disappear before its commit event", () => {
  const view = mount();
  const { entry, key, progress, accepted, notify } = siblingDispatch();
  window.localStorage.removeItem(key);
  window.localStorage.removeItem(progress);
  act(() => {
    notify(progress, accepted);
    notify(key, null);
    notify(progress, null);
  });
  expect(view.result.current).toBe(entry.attemptId);
  act(() => updateMove(entry.attemptId, { committed: true }));
  expect(useMoveActivities.getState().get(entry.attemptId)?.committed).toBe(
    true,
  );
  expect(window.localStorage.getItem(progress)).toBeNull();
  act(() => updateMove(entry.attemptId, null));
  expect(view.result.current).toBeNull();
});

it("keeps the pressing window on its own reads when a sibling settles first, without restoring shared state", () => {
  const view = mount();
  const entry = { ...press(), acceptanceId: "accepted" };
  act(() => beginMove(entry));
  const key = Object.keys(window.localStorage).find((item) =>
    item.endsWith(entry.attemptId),
  );
  if (!key) throw new Error("missing move record");
  window.localStorage.removeItem(key);
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key }));
    updateMove(entry.attemptId, { committed: true });
  });
  expect(view.result.current).toBe(entry.attemptId);
  expect(window.localStorage.getItem(key)).toBeNull();
  act(() => updateMove(entry.attemptId, null));
  expect(view.result.current).toBeNull();
});

it("retires the origin's unsubmitted press on an account switch before dispatch", () => {
  const entry = press();
  beginMove(entry);
  useAuthStore.setState({
    contextMetadata: { userId: "other", username: "Other" },
  });
  useAuthStore.setState({
    contextMetadata: { userId: "viewer", username: "Viewer" },
  });
  const view = mount();
  expect(view.result.current).toBeNull();
});
