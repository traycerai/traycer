import { describe, expect, it, vi } from "vitest";
import type { InputEvent, MouseInputEvent } from "electron";
import { BrowserViewDrawHolds } from "../browser-view-draw-holds";
import {
  BrowserViewAgentFocus,
  READY_TO_COMMIT_EVENT,
} from "../browser-view-agent-focus";
import { BrowserViewAnnotationHost } from "../browser-view-annotation-host";
import { BrowserViewChords } from "../browser-view-chords";
import type {
  BrowserViewEntry,
  BrowserViewNativeIdentity,
} from "../browser-view-entry";
import { BrowserViewEntryFactory } from "../browser-view-entry-factory";
import { BrowserViewEntryRegistry } from "../browser-view-entry-registry";
import { BrowserViewFind } from "../browser-view-find";
import { NativeBrowserViewLifecycle } from "../native-browser-view-lifecycle";
import { BrowserViewPopups } from "../browser-view-popups";
import { BrowserViewDebugSessions } from "../debug-session-for";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { FROM_DEBUGGER, personKey } from "./input-event-fixtures";

function identity(registrationId: string): BrowserViewNativeIdentity {
  const lifecycle = new NativeBrowserViewLifecycle();
  const key = {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: `tab-${registrationId}`,
  };
  lifecycle.completeProvisioning({ ...key, registrationId }, null);
  lifecycle.accept();
  return {
    key,
    registrationId,
    lifecycleWindowId: "window-1",
    ensuredOnConnectionId: null,
    lifecycle,
  };
}

function mouseDown(button: string): MouseInputEvent {
  const mouse: MouseInputEvent = { type: "mouseDown", x: 1, y: 2 };
  Reflect.set(mouse, "button", button);
  return mouse;
}

function guestInput(type: InputEvent["type"], modifiers: number): InputEvent {
  const input: InputEvent = { type, modifiers: [] };
  Reflect.set(input, "_modifiers", modifiers);
  return input;
}

function deliver(contents: FakeWebContents, mouse: MouseInputEvent): number {
  let prevented = 0;
  contents.emit(
    "before-mouse-event",
    {
      preventDefault: (): void => {
        prevented += 1;
      },
    },
    mouse,
  );
  return prevented;
}

function createHarness(isRemoteDebuggingOn: boolean) {
  const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  const send = (): boolean => false;
  const debugSessions = new BrowserViewDebugSessions({
    onDetached: () => undefined,
    isOnScreen: () => false,
  });
  const agentFocus = new BrowserViewAgentFocus({
    entries,
    debugSessions,
    getWindow: () => null,
    isRemoteDebuggingOn: () => isRemoteDebuggingOn,
    send,
  });
  const observed: string[] = [];
  const navigations: string[] = [];
  const factory = new BrowserViewEntryFactory({
    entries,
    annotations: new BrowserViewAnnotationHost({
      entries,
      send,
      debugSessions,
      drawHolds: new BrowserViewDrawHolds(send),
    }),
    find: new BrowserViewFind({ entries, send }),
    popups: new BrowserViewPopups({
      createPopupWindowOptions: () => ({}),
      createPopupWindow: () => {
        throw new Error("popup windows are not created in this test");
      },
      registerPopupWebContents: () => undefined,
      send,
    }),
    chords: new BrowserViewChords({
      getWindow: () => null,
      hostPlatform: "darwin",
      send,
    }),
    observePrimaryProfileOrigin: () => undefined,
    setStatus: () => undefined,
    emitStatus: () => undefined,
    requestZoom: () => undefined,
    refreshViewport: () => undefined,
    agentFocus,
    emitFocus: () => undefined,
    closeEntry: () => undefined,
    observeDesktopInput: (_entry, trigger) => observed.push(trigger),
    observeGuestScroll: () => observed.push("scroll"),
    isRemoteDebuggingOn: () => isRemoteDebuggingOn,
    observeNavigation: (_entry, event) => navigations.push(event),
  });
  const contents = new FakeWebContents();
  factory.createFromWebContents(
    "https://example.test",
    identity("agent"),
    "primary",
    contents,
  );
  return { agentFocus, contents, observed, navigations };
}

describe("BrowserViewEntryFactory", () => {
  it("calls preventDefault exactly when handleGuestMouse drops the press", () => {
    const { agentFocus, contents, observed } = createHarness(false);
    const handleGuestMouse = vi.spyOn(agentFocus, "handleGuestMouse");
    handleGuestMouse.mockReturnValueOnce(true);
    handleGuestMouse.mockReturnValueOnce(false);

    expect(deliver(contents, mouseDown("left"))).toBe(1);
    expect(deliver(contents, mouseDown("left"))).toBe(0);
    expect(handleGuestMouse).toHaveBeenCalledTimes(2);
    expect(observed).toEqual(["pointer"]);
  });

  it("does not observe an injected press as desktop input", () => {
    const { agentFocus, contents, observed } = createHarness(false);
    vi.spyOn(agentFocus, "takeInjectedPress").mockReturnValueOnce(true);

    expect(deliver(contents, mouseDown("left"))).toBe(0);
    expect(observed).toEqual([]);

    deliver(contents, mouseDown("left"));
    expect(observed).toEqual(["pointer"]);
  });

  it("observes no press, wheel or touch as desktop input while the run has a DevTools port open, and still a key", () => {
    const { contents, observed } = createHarness(true);

    deliver(contents, mouseDown("left"));
    // `Input.synthesizeScrollGesture` there sends a wheel or a touch unmarked.
    contents.emit("input-event", {}, guestInput("mouseWheel", 0));
    contents.emit("input-event", {}, guestInput("touchStart", 0));
    expect(observed).toEqual([]);

    contents.emit(
      "before-input-event",
      { preventDefault: () => undefined },
      personKey("a", "KeyA"),
    );
    expect(observed).toEqual(["keyboard"]);
  });

  it("observes a wheel the person made as desktop input, and none a debugger sent", () => {
    const { contents, observed } = createHarness(false);

    contents.emit("input-event", {}, guestInput("mouseWheel", FROM_DEBUGGER));
    contents.emit("input-event", {}, guestInput("gestureScrollBegin", 0));
    expect(observed).toEqual(["scroll"]);

    contents.emit("input-event", {}, guestInput("mouseWheel", 0));
    expect(observed).toEqual(["scroll", "wheel"]);
  });

  it("observes a touch the person made as desktop input, and none a debugger sent", () => {
    const { contents, observed } = createHarness(false);

    contents.emit("input-event", {}, guestInput("touchStart", FROM_DEBUGGER));
    contents.emit("input-event", {}, guestInput("touchMove", FROM_DEBUGGER));
    contents.emit("input-event", {}, guestInput("gestureScrollBegin", 0));
    expect(observed).toEqual(["scroll"]);

    contents.emit("input-event", {}, guestInput("touchStart", 0));
    expect(observed).toEqual(["scroll", "pointer"]);
  });

  it("does not observe a buttonless press as desktop input", () => {
    const { contents, observed } = createHarness(false);

    expect(deliver(contents, mouseDown("none"))).toBe(0);
    expect(observed).toEqual([]);
  });

  it("reports a guest frame navigation, and skips an in-place start", () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const send = (): boolean => false;
    const debugSessions = new BrowserViewDebugSessions({
      onDetached: () => undefined,
      isOnScreen: () => false,
    });
    const agentFocus = new BrowserViewAgentFocus({
      entries,
      debugSessions,
      getWindow: () => null,
      isRemoteDebuggingOn: () => false,
      send,
    });
    const annotations = new BrowserViewAnnotationHost({
      entries,
      send,
      debugSessions,
      drawHolds: new BrowserViewDrawHolds(send),
    });
    const factory = new BrowserViewEntryFactory({
      entries,
      annotations,
      find: new BrowserViewFind({ entries, send }),
      popups: new BrowserViewPopups({
        createPopupWindowOptions: () => ({}),
        createPopupWindow: () => {
          throw new Error("popup windows are not created in this test");
        },
        registerPopupWebContents: () => undefined,
        send,
      }),
      chords: new BrowserViewChords({
        getWindow: () => null,
        hostPlatform: "darwin",
        send,
      }),
      observePrimaryProfileOrigin: () => undefined,
      setStatus: () => undefined,
      emitStatus: () => undefined,
      requestZoom: () => undefined,
      refreshViewport: () => undefined,
      agentFocus,
      emitFocus: () => undefined,
      closeEntry: () => undefined,
      observeDesktopInput: () => undefined,
      observeGuestScroll: () => undefined,
      isRemoteDebuggingOn: () => false,
      observeNavigation: () => undefined,
    });
    const contents = new FakeWebContents();
    const entry = factory.createFromWebContents(
      "https://example.test",
      identity("agent"),
      "primary",
      contents,
    );
    const navigationEnded = vi.spyOn(annotations, "end");
    const frameReadyToCommit = vi.spyOn(agentFocus, "frameReadyToCommit");
    const frameCommitted = vi.spyOn(agentFocus, "frameCommitted");
    const navigationStarted = vi.spyOn(agentFocus, "navigationStarted");
    const loadingStopped = vi.spyOn(agentFocus, "loadingStopped");
    contents.emit(
      "did-start-navigation",
      {},
      "https://example.test/next",
      true,
      true,
      4,
      5,
    );
    contents.emit(
      "did-start-navigation",
      {},
      "https://example.test/frame",
      false,
      false,
      6,
      7,
    );
    contents.emit(
      READY_TO_COMMIT_EVENT,
      {},
      "https://example.test/next",
      true,
      true,
      1,
      2,
    );
    expect(navigationEnded).not.toHaveBeenCalled();
    expect(frameReadyToCommit).not.toHaveBeenCalled();
    expect(frameCommitted).not.toHaveBeenCalled();
    expect(navigationStarted).not.toHaveBeenCalled();
    expect(loadingStopped).not.toHaveBeenCalled();
    contents.emit(
      READY_TO_COMMIT_EVENT,
      {},
      "https://example.test/next",
      false,
      true,
      3,
      4,
    );
    contents.emit(
      "did-start-navigation",
      {},
      "https://example.test/next",
      false,
      true,
      4,
      5,
    );
    contents.emit(
      "did-frame-navigate",
      {},
      "https://example.test/next",
      200,
      "OK",
      true,
      6,
      7,
    );
    contents.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "name not resolved",
      "https://example.test/next",
      true,
      8,
      9,
    );
    contents.emit("did-stop-loading");
    expect(navigationEnded.mock.calls).toEqual([[entry, "navigation"]]);
    expect(frameReadyToCommit.mock.calls).toEqual([
      [entry, { processId: 3, routingId: 4 }],
    ]);
    expect(frameCommitted.mock.calls).toEqual([
      [entry, { processId: 6, routingId: 7 }, true],
      [entry, { processId: 8, routingId: 9 }, true],
    ]);
    expect(navigationStarted.mock.calls).toEqual([[entry]]);
    expect(loadingStopped.mock.calls).toEqual([[entry]]);
  });

  it("reports the top frame's cross-document starts, reloads and commits for its captures, and nothing for a hash change or a subframe", () => {
    const { contents, navigations } = createHarness(false);
    const url = "https://example.test/";
    // A hash change: a same-document start, then an in-page commit.
    contents.emit("did-start-navigation", {}, `${url}#b`, true, true, 1, 2);
    contents.emit("did-navigate-in-page", {}, `${url}#b`, true, 1, 2);
    // A subframe changing documents.
    contents.emit("did-start-navigation", {}, url, false, false, 3, 4);
    contents.emit("did-frame-navigate", {}, url, 200, "OK", false, 3, 4);
    contents.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "name not resolved",
      url,
      false,
      3,
      4,
    );
    expect(navigations).toEqual([]);

    // A navigation, then a reload of the same URL.
    for (let load = 0; load < 2; load += 1) {
      contents.emit("did-start-navigation", {}, url, false, true, 1, 2);
      contents.emit("did-frame-navigate", {}, url, 200, "OK", true, 1, 2);
      contents.emit("did-stop-loading");
    }
    // An error page committing.
    contents.emit("did-start-navigation", {}, url, false, true, 1, 2);
    contents.emit(
      "did-fail-provisional-load",
      {},
      -105,
      "name not resolved",
      url,
      true,
      1,
      2,
    );
    expect(navigations).toEqual([
      "start",
      "commit",
      "stop",
      "start",
      "commit",
      "stop",
      "start",
      "commit",
    ]);
  });
});
