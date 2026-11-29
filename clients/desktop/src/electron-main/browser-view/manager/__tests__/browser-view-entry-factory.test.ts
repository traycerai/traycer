import { describe, expect, it, vi } from "vitest";
import type { MouseInputEvent } from "electron";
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
    lifecycle,
  };
}

function mouseDown(button: string): MouseInputEvent {
  const mouse: MouseInputEvent = { type: "mouseDown", x: 1, y: 2 };
  Reflect.set(mouse, "button", button);
  return mouse;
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

function createHarness() {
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
    send,
  });
  const observed: string[] = [];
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
  });
  const contents = new FakeWebContents();
  factory.createFromWebContents(
    "https://example.test",
    identity("agent"),
    "primary",
    contents,
  );
  return { agentFocus, contents, observed };
}

describe("BrowserViewEntryFactory", () => {
  it("calls preventDefault exactly when handleGuestMouse drops the press", () => {
    const { agentFocus, contents, observed } = createHarness();
    const handleGuestMouse = vi.spyOn(agentFocus, "handleGuestMouse");
    handleGuestMouse.mockReturnValueOnce(true);
    handleGuestMouse.mockReturnValueOnce(false);

    expect(deliver(contents, mouseDown("left"))).toBe(1);
    expect(deliver(contents, mouseDown("left"))).toBe(0);
    expect(handleGuestMouse).toHaveBeenCalledTimes(2);
    expect(observed).toEqual(["pointer"]);
  });

  it("does not observe a buttonless press as desktop input", () => {
    const { contents, observed } = createHarness();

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
      [entry, { processId: 6, routingId: 7 }],
      [entry, { processId: 8, routingId: 9 }],
    ]);
    expect(loadingStopped.mock.calls).toEqual([[entry]]);
  });
});
