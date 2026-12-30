import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addBreadcrumb,
  getGlobalScope,
  getIsolationScope,
  Scope,
  setTag,
  type Breadcrumb,
} from "@sentry/browser";
import { forwardScopeToNative } from "../src/native-crash-context";
import { PAGE_BREADCRUMB_CATEGORIES } from "@traycer-clients/shared/crash-reports/report-egress";
import { approveVisibleScreen } from "@traycer-clients/shared/crash-reports/page-crash-reports";
import { fieldOf, resetSentry, startClient } from "./sentry-test-support";

/**
 * The plugin `native-crash-context.ts` registers at load. The mock has to be
 * in place before that import, which vitest hoists.
 */
const bridge = vi.hoisted(() => {
  const plugin = {
    setTag: vi.fn((_options: { key: string; value: string | null }) =>
      Promise.resolve(),
    ),
    setContext: vi.fn(
      (_options: {
        key: string;
        value: Readonly<Record<string, unknown>> | null;
      }) => Promise.resolve(),
    ),
    addBreadcrumb: vi.fn((_options: Record<string, unknown>) =>
      Promise.resolve(),
    ),
    clearBreadcrumbs: vi.fn(() => Promise.resolve()),
  };
  const registered: string[] = [];
  return { plugin, registered };
});

vi.mock("@capacitor/core", () => ({
  registerPlugin: (name: string) => {
    bridge.registered.push(name);
    return bridge.plugin;
  },
}));

afterEach(async () => {
  bridge.plugin.setTag.mockReset();
  bridge.plugin.setContext.mockReset();
  bridge.plugin.addBreadcrumb.mockReset();
  bridge.plugin.clearBreadcrumbs.mockReset();
  bridge.plugin.setTag.mockImplementation(() => Promise.resolve());
  bridge.plugin.setContext.mockImplementation(() => Promise.resolve());
  bridge.plugin.addBreadcrumb.mockImplementation(() => Promise.resolve());
  bridge.plugin.clearBreadcrumbs.mockImplementation(() => Promise.resolve());
  await resetSentry();
});

function patchedScope(): Scope {
  const scope = new Scope();
  forwardScopeToNative(scope);
  bridge.plugin.setTag.mockClear();
  bridge.plugin.setContext.mockClear();
  bridge.plugin.addBreadcrumb.mockClear();
  bridge.plugin.clearBreadcrumbs.mockClear();
  return scope;
}

describe("forwardScopeToNative", () => {
  it("registers the TraycerCrashContext plugin", () => {
    expect(bridge.registered).toContain("TraycerCrashContext");
  });

  it("sends a string tag unchanged", () => {
    const scope = patchedScope();
    expect(scope.setTag("screen", "canvas")).toBe(scope);
    expect(bridge.plugin.setTag.mock.calls.map((call) => call[0])).toEqual([
      { key: "screen", value: "canvas" },
    ]);
    expect(scope.getScopeData().tags.screen).toBe("canvas");
  });

  it("sends null for a null or undefined tag", () => {
    const scope = patchedScope();
    scope.setTag("screen", null);
    scope.setTag("gone", undefined);
    expect(bridge.plugin.setTag.mock.calls.map((call) => call[0])).toEqual([
      { key: "screen", value: null },
      { key: "gone", value: null },
    ]);
  });

  it("sends any other tag value as text", () => {
    const scope = patchedScope();
    scope.setTag("boards", 200);
    scope.setTag("live", false);
    expect(bridge.plugin.setTag.mock.calls.map((call) => call[0])).toEqual([
      { key: "boards", value: "200" },
      { key: "live", value: "false" },
    ]);
    expect(scope.getScopeData().tags.boards).toBe(200);
    expect(scope.getScopeData().tags.live).toBe(false);
  });

  it("sends one setTag per entry of setTags", () => {
    const scope = patchedScope();
    scope.setTags({ screen: "canvas", boards: 8, empty: null });
    expect(bridge.plugin.setTag.mock.calls.map((call) => call[0])).toEqual([
      { key: "screen", value: "canvas" },
      { key: "boards", value: "8" },
      { key: "empty", value: null },
    ]);
    expect(scope.getScopeData().tags.screen).toBe("canvas");
  });

  it("sends a context, and null when it is removed", () => {
    const scope = patchedScope();
    const counts = { boards: 200, live_boards: 8 };
    scope.setContext("screen_details", counts);
    expect(bridge.plugin.setContext).toHaveBeenCalledTimes(1);
    expect(bridge.plugin.setContext).toHaveBeenCalledWith({
      key: "screen_details",
      value: counts,
    });
    expect(scope.getScopeData().contexts.screen_details).toEqual(counts);

    bridge.plugin.setContext.mockClear();
    scope.setContext("screen_details", null);
    expect(bridge.plugin.setContext).toHaveBeenCalledWith({
      key: "screen_details",
      value: null,
    });
  });

  it("sends nothing for the device, os and app contexts", () => {
    const scope = patchedScope();
    scope.setContext("device", { model: "Pixel" });
    scope.setContext("os", { name: "Android" });
    scope.setContext("app", { app_identifier: "ai.traycer.app" });
    expect(bridge.plugin.setContext).not.toHaveBeenCalled();
    expect(scope.getScopeData().contexts.device).toMatchObject({
      model: "Pixel",
    });
    expect(scope.getScopeData().contexts.os).toMatchObject({ name: "Android" });
    expect(scope.getScopeData().contexts.app).toMatchObject({
      app_identifier: "ai.traycer.app",
    });
  });

  it("forwards the breadcrumb the scope kept, with log turned into debug", () => {
    const scope = patchedScope();
    const breadcrumb: Breadcrumb = {
      timestamp: 1_700_000_100,
      type: "http",
      category: "fetch",
      level: "log",
      message: "GET",
      data: { url: "https://api.example/path?q=1", status_code: 204 },
    };
    expect(scope.addBreadcrumb(breadcrumb)).toBe(scope);
    const kept = scope.getLastBreadcrumb();
    expect(kept?.level).toBe("log");
    expect(bridge.plugin.addBreadcrumb).toHaveBeenCalledTimes(1);
    expect(bridge.plugin.addBreadcrumb).toHaveBeenCalledWith({
      timestamp: kept?.timestamp,
      type: "http",
      category: "fetch",
      level: "debug",
      message: "GET",
      data: kept?.data,
    });
  });

  it("forwards nothing when the scope kept no breadcrumb", () => {
    const scope = patchedScope();
    scope.addBreadcrumb({ message: "dropped", category: "console" }, 0);
    expect(bridge.plugin.addBreadcrumb).not.toHaveBeenCalled();
    expect(scope.getLastBreadcrumb()).toBeUndefined();
  });

  it("sends clearBreadcrumbs", () => {
    const scope = patchedScope();
    scope.addBreadcrumb({ message: "one", category: "console" });
    bridge.plugin.clearBreadcrumbs.mockClear();
    expect(scope.clearBreadcrumbs()).toBe(scope);
    expect(bridge.plugin.clearBreadcrumbs).toHaveBeenCalledTimes(1);
    expect(scope.getLastBreadcrumb()).toBeUndefined();
  });

  it("does not forward setUser", () => {
    const scope = patchedScope();
    scope.setUser({ id: "person-1" });
    expect(bridge.plugin.setTag).not.toHaveBeenCalled();
    expect(bridge.plugin.setContext).not.toHaveBeenCalled();
    expect(bridge.plugin.addBreadcrumb).not.toHaveBeenCalled();
    expect(bridge.plugin.clearBreadcrumbs).not.toHaveBeenCalled();
    expect(scope.getUser()).toMatchObject({ id: "person-1" });
  });

  it("swallows a rejected plugin call and still keeps the tag", async () => {
    const scope = patchedScope();
    bridge.plugin.setTag.mockRejectedValueOnce(new Error("bridge down"));
    expect(() => scope.setTag("screen", "chat")).not.toThrow();
    await Promise.resolve();
    expect(scope.getScopeData().tags.screen).toBe("chat");
  });

  it("swallows a synchronous plugin throw and still keeps the context", () => {
    const scope = patchedScope();
    bridge.plugin.setContext.mockImplementationOnce(() => {
      throw new Error("bridge down");
    });
    expect(() =>
      scope.setContext("screen_details", { boards: 1, live_boards: 0 }),
    ).not.toThrow();
    expect(scope.getScopeData().contexts.screen_details).toEqual({
      boards: 1,
      live_boards: 0,
    });
  });

  it("does not send twice when the same scope is patched again", () => {
    const once = new Scope();
    forwardScopeToNative(once);
    bridge.plugin.setTag.mockClear();
    once.setTag("screen", "home");
    const onceCalls = bridge.plugin.setTag.mock.calls.length;

    const twice = new Scope();
    forwardScopeToNative(twice);
    forwardScopeToNative(twice);
    bridge.plugin.setTag.mockClear();
    twice.setTag("screen", "home");
    expect(onceCalls).toBeGreaterThan(0);
    expect(bridge.plugin.setTag.mock.calls.length).toBe(onceCalls);
  });

  it("sends a tag from Sentry.setTag once", () => {
    startClient("staging");
    // The page patches both scopes. Sentry.setTag writes the isolation scope.
    forwardScopeToNative(getIsolationScope());
    forwardScopeToNative(getGlobalScope());
    bridge.plugin.setTag.mockClear();
    setTag("screen", "canvas");
    expect(bridge.plugin.setTag.mock.calls.map((call) => call[0])).toEqual([
      { key: "screen", value: "canvas" },
    ]);
    expect(getIsolationScope().getScopeData().tags.screen).toBe("canvas");
  });

  it("forwards the fetch breadcrumb beforeBreadcrumb already cut to its origin", () => {
    startClient("staging");
    forwardScopeToNative(getIsolationScope());
    addBreadcrumb({
      category: "fetch",
      type: "http",
      level: "info",
      data: {
        url: "https://api.example/v1/tasks/abc?code=secret",
        method: "GET",
        status_code: 200,
        secret: "not-forwarded",
      },
    });
    expect(bridge.plugin.addBreadcrumb).toHaveBeenCalledTimes(1);
    const forwarded = bridge.plugin.addBreadcrumb.mock.calls[0]?.[0];
    const data = fieldOf(forwarded, "data");
    expect(forwarded).toMatchObject({
      category: "fetch",
      type: "http",
      level: "info",
    });
    expect(data).toEqual({
      url: "https://api.example/",
      method: "GET",
      status_code: 200,
    });
    const url = fieldOf(data, "url");
    expect(url).toBe("https://api.example/");
    expect(String(url)).not.toContain("/v1");
    expect(String(url)).not.toContain("code=");
    expect(getIsolationScope().getLastBreadcrumb()?.data?.url).toBe(url);
  });
});

describe("approveVisibleScreen", () => {
  type BridgeCall =
    | {
        readonly method: "setContext";
        readonly key: string;
        readonly value: unknown;
      }
    | {
        readonly method: "setTag";
        readonly key: string;
        readonly value: unknown;
      };

  const canvasCounts = { boards: 200, live_boards: 8, canvas_page: false };

  function recordCalls(): BridgeCall[] {
    const calls: BridgeCall[] = [];
    bridge.plugin.setContext.mockImplementation((options) => {
      calls.push({
        method: "setContext",
        key: options.key,
        value: options.value,
      });
      return Promise.resolve();
    });
    bridge.plugin.setTag.mockImplementation((options) => {
      calls.push({
        method: "setTag",
        key: options.key,
        value: options.value,
      });
      return Promise.resolve();
    });
    return calls;
  }

  it("clears the counts before the screen changes, then sets the new canvas counts", () => {
    startClient("staging");
    forwardScopeToNative(getIsolationScope());
    bridge.plugin.setTag.mockClear();
    bridge.plugin.setContext.mockClear();
    const calls = recordCalls();

    approveVisibleScreen({ kind: "chat" });
    approveVisibleScreen({
      kind: "canvas",
      counts: { boards: 200, liveBoards: 8, inCanvasPage: false },
    });
    approveVisibleScreen({ kind: "notifications" });

    expect(calls).toEqual([
      { method: "setContext", key: "screen_details", value: null },
      { method: "setTag", key: "screen", value: "chat" },
      { method: "setContext", key: "screen_details", value: null },
      { method: "setTag", key: "screen", value: "canvas" },
      { method: "setContext", key: "screen_details", value: canvasCounts },
      { method: "setContext", key: "screen_details", value: null },
      { method: "setTag", key: "screen", value: "notifications" },
    ]);

    // Every prefix: a screen is never paired with another screen's counts.
    // Null counts are the gap between the clear and the new canvas counts.
    let screen: string | null = null;
    let counts: unknown = null;
    for (const call of calls) {
      if (call.method === "setTag" && call.key === "screen") {
        screen = typeof call.value === "string" ? call.value : null;
      }
      if (call.method === "setContext" && call.key === "screen_details") {
        counts = call.value;
      }
      if (counts !== null) {
        expect({ screen, counts }).toEqual({
          screen: "canvas",
          counts: canvasCounts,
        });
      }
    }
  });
});

describe("PAGE_BREADCRUMB_CATEGORIES", () => {
  it("is the page trail the native allow-list mirrors", () => {
    expect([...PAGE_BREADCRUMB_CATEGORIES]).toEqual([
      "console",
      "fetch",
      "xhr",
      "navigation",
      "ui.click",
      "ui.input",
      "sentry.event",
    ]);
  });
});
