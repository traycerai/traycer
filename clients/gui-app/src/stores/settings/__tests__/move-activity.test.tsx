import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRefreshMovedHostOwnership } from "@/hooks/auth/use-host-ownership";
import { authQueryKeys } from "@/lib/query-keys";
import { scopedPersistKey } from "@/lib/persist/keys";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  beginMove,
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

it("resumes a quiet move but ignores its late answers after a new press", () => {
  const view = mount();
  const entry = { ...press(), acceptanceId: "first" };
  act(() => beginMove(entry));
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(view.result.current).toBeNull();
  act(() => updateMove(entry.attemptId, { lastAnswer: Date.now() }));
  expect(view.result.current).toBe(entry.attemptId);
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
});

it("rereads the live sibling record instead of playing back a stale storage event", () => {
  const view = mount();
  const entry = press();
  act(() => beginMove(entry));
  const key = scopedPersistKey("moving", entry.userId, entry.hostId);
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
    entry.hostId,
  );
  const notify = (name: string, newValue: string | null) => {
    window.dispatchEvent(new StorageEvent("storage", { key: name, newValue }));
  };
  window.localStorage.setItem(key, JSON.stringify(entry));
  act(() => notify(key, JSON.stringify(entry)));
  expect(useMoveActivities.getState().get(entry.attemptId)?.committed).toBe(
    false,
  );
  const accepted = JSON.stringify({ ...entry, committed: true });
  window.localStorage.setItem(key, accepted);
  return { entry, key, accepted, notify };
}

it.each([
  ["local", true],
  ["local", false],
  ["personal", true],
  ["personal", false],
] as const)(
  "refreshes the sibling owner once after a return to %s retires before its events arrive (saw press %s)",
  (destinationKind, sawPress) => {
    const client = new QueryClient();
    const entry: MoveActivity = {
      ...press(),
      direction:
        destinationKind === "local" ? "team_to_local" : "team_to_personal",
      sourceEnvironmentId: "team",
      targetEnvironmentId: destinationKind === "local" ? null : "personal",
      destinationKind,
    };
    const key = scopedPersistKey("moving", entry.userId, entry.hostId);
    const owner = authQueryKeys.hostOwnership({}, entry.userId, entry.hostId);
    client.setQueryData(owner, { owner: "old" });
    const view = renderHook(
      () => {
        useMoveActivityBridge("viewer");
        useRefreshMovedHostOwnership("viewer");
        return useMovingHost(entry.hostId);
      },
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    const reset = vi.spyOn(client, "resetQueries");
    if (sawPress) {
      const newValue = JSON.stringify(entry);
      window.localStorage.setItem(key, newValue);
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
      });
      expect(view.result.current).toBe(entry.attemptId);
      window.localStorage.removeItem(key);
    }
    const dispatched = {
      ...entry,
      acceptanceId: destinationKind === "local" ? null : crypto.randomUUID(),
    };
    const accepted = JSON.stringify({ ...dispatched, committed: true });
    act(() => {
      if (dispatched.acceptanceId)
        window.dispatchEvent(
          new StorageEvent("storage", {
            key,
            newValue: JSON.stringify(dispatched),
          }),
        );
      window.dispatchEvent(
        new StorageEvent("storage", { key, newValue: accepted }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", { key, oldValue: accepted }),
      );
    });
    expect(client.getQueryData(owner)).toBeUndefined();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(view.result.current).toBeNull();
    view.unmount();
    client.clear();
  },
);

it("ignores an abandoned press that already expired before opening the window", () => {
  const entry = press();
  window.localStorage.setItem(
    scopedPersistKey("moving", entry.userId, entry.hostId),
    JSON.stringify(entry),
  );
  vi.advanceTimersByTime(60_000);
  mount();
  expect(useMoveActivities.getState().size).toBe(0);
});

it("preserves the local stop when older progress arrives from a sibling", () => {
  const view = mount();
  const { entry, key, notify } = siblingDispatch();
  act(() =>
    updateMove(entry.attemptId, {
      stopped: true,
      lastAnswer: entry.lastAnswer + 1,
    }),
  );
  const older = JSON.stringify(entry);
  window.localStorage.setItem(key, older);
  act(() => notify(key, older));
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
  const { entry, key, accepted, notify } = siblingDispatch();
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
    expect(window.localStorage.getItem(key)).toBe(accepted);
    act(() => updateMove(entry.attemptId, null));
    expect(client.getQueryData(owner)).toBeUndefined();
    expect(window.localStorage.getItem(key)).toBe(accepted);
    act(() => {
      notify(key, accepted);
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

it("keeps observing a sibling's dispatch when the record disappears before its commit event", () => {
  const view = mount();
  const { entry, key, accepted, notify } = siblingDispatch();
  window.localStorage.removeItem(key);
  act(() => {
    notify(key, accepted);
    window.dispatchEvent(
      new StorageEvent("storage", { key, oldValue: accepted }),
    );
  });
  expect(view.result.current).toBe(entry.attemptId);
  act(() => updateMove(entry.attemptId, { committed: true }));
  expect(useMoveActivities.getState().get(entry.attemptId)?.committed).toBe(
    true,
  );
  expect(window.localStorage.getItem(key)).toBeNull();
  act(() => updateMove(entry.attemptId, null));
  expect(view.result.current).toBeNull();
});

it("does not recreate an externally removed record while the pressing window keeps watching", () => {
  const view = mount();
  const entry = { ...press(), acceptanceId: "accepted" };
  act(() => beginMove(entry));
  const key = scopedPersistKey("moving", entry.userId, entry.hostId);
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

it("keeps working in the pressing window when storage blocks writes", () => {
  const view = mount();
  const entry = { ...press(), acceptanceId: "accepted" };
  const storage = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("Storage blocked");
    });
  try {
    act(() => beginMove(entry));
    expect(view.result.current).toBe(entry.attemptId);
    act(() => updateMove(entry.attemptId, { committed: true }));
    expect(useMoveActivities.getState().get(entry.attemptId)?.committed).toBe(
      true,
    );
    act(() => updateMove(entry.attemptId, null));
    expect(view.result.current).toBeNull();
  } finally {
    storage.mockRestore();
  }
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
