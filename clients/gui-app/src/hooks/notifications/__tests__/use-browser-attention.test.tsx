import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { categoryForNotificationSource } from "@/lib/notifications/notification-category";
import type {
  MergedNotificationRow,
  MergedNotificationSource,
} from "@/stores/notifications/merged-notifications";

const rowsState = vi.hoisted<{ current: ReadonlyArray<unknown> }>(() => ({
  current: [],
}));
const markAsRead = vi.hoisted(() => vi.fn<(row: unknown) => void>());
const actionsState = vi.hoisted<{ current: (row: unknown) => void }>(() => ({
  current: () => {},
}));

vi.mock("@/stores/notifications/merged-notifications", () => ({
  useMergedNotificationSelector: (
    select: (rows: readonly unknown[]) => unknown,
  ) => select(rowsState.current),
  useNotificationReadActions: () => ({ markAsRead: actionsState.current }),
}));

import {
  useBrowserAttention,
  useConsumeBrowserAttention,
  type BrowserAttentionTarget,
} from "@/hooks/notifications/use-browser-attention";

const TARGET: BrowserAttentionTarget = {
  epicId: "epic-1",
  hostId: "host-1",
  sessionId: "session-1",
  tabId: "tab-1",
};

function row(overrides: Partial<MergedNotificationRow>): MergedNotificationRow {
  return makeMergedNotificationRow({
    feedId: "host:b1",
    hostKind: "browser.human.needed",
    severity: "needs_action",
    originHostId: "host-1",
    payload: {
      kind: "browserSession",
      epicId: "epic-1",
      sessionId: "session-1",
      tabId: "tab-1",
      requestingChatId: undefined,
    },
    ...overrides,
  });
}

function setFocus(visible: boolean, focused: boolean): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  vi.spyOn(document, "hasFocus").mockReturnValue(focused);
}

describe("browser attention by target", () => {
  function browserAttentionMatches(
    entry: MergedNotificationRow,
    target: BrowserAttentionTarget,
  ): boolean {
    rowsState.current = [entry];
    const hook = renderHook(() => useBrowserAttention(target));
    const matches = hook.result.current;
    hook.unmount();
    return matches;
  }

  it("matches an unread unresolved row for the exact target", () => {
    expect(browserAttentionMatches(row({}), TARGET)).toBe(true);
  });

  it.each([
    ["epic", { epicId: "other" }],
    ["host", { hostId: "other" }],
    ["session", { sessionId: "other" }],
    ["tab", { tabId: "other" }],
  ])("does not match a different %s", (_name, override) => {
    expect(browserAttentionMatches(row({}), { ...TARGET, ...override })).toBe(
      false,
    );
  });

  it("excludes read and resolved rows", () => {
    expect(browserAttentionMatches(row({ readAt: 5 }), TARGET)).toBe(false);
    expect(browserAttentionMatches(row({ resolvedAt: 5 }), TARGET)).toBe(false);
  });

  it("ignores other kinds", () => {
    expect(
      browserAttentionMatches(row({ hostKind: "approval.requested" }), TARGET),
    ).toBe(false);
  });
});

describe("useBrowserAttention", () => {
  it("reflects whether any row matches", () => {
    rowsState.current = [row({})];
    expect(renderHook(() => useBrowserAttention(TARGET)).result.current).toBe(
      true,
    );
    rowsState.current = [row({ readAt: 1 })];
    expect(renderHook(() => useBrowserAttention(TARGET)).result.current).toBe(
      false,
    );
  });
});

describe("useConsumeBrowserAttention", () => {
  beforeEach(() => {
    markAsRead.mockReset();
    actionsState.current = (r) => markAsRead(r);
    rowsState.current = [row({})];
    setFocus(true, true);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("marks the matching row read when active, visible and focused", () => {
    renderHook(() => useConsumeBrowserAttention(TARGET, true));
    expect(markAsRead).toHaveBeenCalledTimes(1);
    expect(markAsRead).toHaveBeenCalledWith(rowsState.current[0]);
  });

  it("does nothing when inactive", () => {
    renderHook(() => useConsumeBrowserAttention(TARGET, false));
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("waits for document focus, then consumes on the focus event", () => {
    setFocus(true, false);
    renderHook(() => useConsumeBrowserAttention(TARGET, true));
    expect(markAsRead).not.toHaveBeenCalled();
    setFocus(true, true);
    window.dispatchEvent(new Event("focus"));
    expect(markAsRead).toHaveBeenCalledTimes(1);
  });

  it("waits for visibility, then consumes on visibilitychange", () => {
    setFocus(false, true);
    renderHook(() => useConsumeBrowserAttention(TARGET, true));
    expect(markAsRead).not.toHaveBeenCalled();
    setFocus(true, true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(markAsRead).toHaveBeenCalledTimes(1);
  });

  it("removes its listeners on unmount", () => {
    setFocus(true, false);
    const { unmount } = renderHook(() =>
      useConsumeBrowserAttention(TARGET, true),
    );
    unmount();
    setFocus(true, true);
    window.dispatchEvent(new Event("focus"));
    expect(markAsRead).not.toHaveBeenCalled();
  });

  it("does not re-mark an occurrence when the actions identity changes", () => {
    const { rerender } = renderHook(() =>
      useConsumeBrowserAttention(TARGET, true),
    );
    expect(markAsRead).toHaveBeenCalledTimes(1);
    actionsState.current = (r) => markAsRead(r);
    rerender();
    expect(markAsRead).toHaveBeenCalledTimes(1);
  });

  it("consumes a newer occurrence of the same feed row", () => {
    const { rerender } = renderHook(() =>
      useConsumeBrowserAttention(TARGET, true),
    );
    const newer = row({ createdAt: 99 });
    rowsState.current = [newer];
    actionsState.current = (r) => markAsRead(r);
    rerender();
    expect(markAsRead).toHaveBeenCalledTimes(2);
    expect(markAsRead).toHaveBeenLastCalledWith(newer);
  });

  it("retries a still-unread row on the next window focus without going inactive", () => {
    renderHook(() => useConsumeBrowserAttention(TARGET, true));
    expect(markAsRead).toHaveBeenCalledTimes(1);
    setFocus(true, false);
    window.dispatchEvent(new Event("blur"));
    setFocus(true, true);
    window.dispatchEvent(new Event("focus"));
    expect(markAsRead).toHaveBeenCalledTimes(2);
  });

  it("retries once, not twice, when focus and visibilitychange both fire on return", () => {
    renderHook(() => useConsumeBrowserAttention(TARGET, true));
    expect(markAsRead).toHaveBeenCalledTimes(1);
    setFocus(true, false);
    window.dispatchEvent(new Event("blur"));
    setFocus(true, true);
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(markAsRead).toHaveBeenCalledTimes(2);
  });

  it("retries once when visibilitychange fires before focus on return", () => {
    renderHook(() => useConsumeBrowserAttention(TARGET, true));
    expect(markAsRead).toHaveBeenCalledTimes(1);
    setFocus(false, false);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("blur"));
    setFocus(true, true);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    expect(markAsRead).toHaveBeenCalledTimes(2);
  });

  it("removes its blur listener on unmount", () => {
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = renderHook(() =>
      useConsumeBrowserAttention(TARGET, true),
    );
    unmount();
    expect(remove).toHaveBeenCalledWith("blur", expect.any(Function));
  });

  it("retries a still-unread row when the document goes hidden then visible", () => {
    renderHook(() => useConsumeBrowserAttention(TARGET, true));
    expect(markAsRead).toHaveBeenCalledTimes(1);
    setFocus(false, true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(markAsRead).toHaveBeenCalledTimes(1);
    setFocus(true, true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(markAsRead).toHaveBeenCalledTimes(2);
  });

  it("does not mark a row again on foreground once it is actually read", () => {
    const { rerender } = renderHook(() =>
      useConsumeBrowserAttention(TARGET, true),
    );
    expect(markAsRead).toHaveBeenCalledTimes(1);
    rowsState.current = [row({ readAt: 5 })];
    rerender();
    setFocus(true, false);
    window.dispatchEvent(new Event("blur"));
    setFocus(true, true);
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(markAsRead).toHaveBeenCalledTimes(1);
  });

  it("does not consume rows for another tab", () => {
    rowsState.current = [
      row({
        payload: {
          kind: "browserSession",
          epicId: "epic-1",
          sessionId: "session-1",
          tabId: "tab-2",
          requestingChatId: undefined,
        },
      }),
    ];
    renderHook(() => useConsumeBrowserAttention(TARGET, true));
    expect(markAsRead).not.toHaveBeenCalled();
  });
});
function makeMergedNotificationRow(
  overrides: Partial<MergedNotificationRow> &
    Pick<MergedNotificationRow, "feedId">,
): MergedNotificationRow {
  const source: MergedNotificationSource = overrides.source ?? "host";
  return {
    source,
    sourceId: overrides.feedId,
    createdAt: 0,
    readAt: null,
    title: "Notification",
    body: "Body",
    payload: null,
    agentSurface: null,
    hostKind: null,
    appLocalKind: null,
    severity: "info",
    outcome: null,
    resolvedAt: null,
    sourceRef: null,
    originHostId: null,
    category: categoryForNotificationSource(source),
    ...overrides,
  };
}
