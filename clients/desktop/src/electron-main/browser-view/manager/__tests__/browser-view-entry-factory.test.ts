import { tabForReloadKey } from "../../../menu/tab-reload-key";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Input, InputEvent, MouseInputEvent } from "electron";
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
import { BrowserViewUserActivation } from "../browser-view-user-activation";
import { BrowserViewFind } from "../browser-view-find";
import {
  BrowserViewGuestRest,
  GUEST_RESET_RETRY_MS,
} from "../browser-view-guest-rest";
import { BrowserViewGuestThrottling } from "../browser-view-guest-throttling";
import type { MouseSender } from "../browser-view-mouse-aim";
import { NativeBrowserViewLifecycle } from "../native-browser-view-lifecycle";
import { BrowserViewPopups } from "../browser-view-popups";
import {
  GUEST_FRAME_PRESS_CHANNEL,
  type GuestFramePress,
} from "../../../../ipc-contracts/guest-frame-press-channel";
import { GUEST_PROMPT_RELAYED_CHANNEL } from "../../../../ipc-contracts/guest-prompt-channel";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import { BrowserViewDebugSessions } from "../debug-session-for";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";
import { PageWithHosts } from "../../../windows/__tests__/page-with-hosts";
import { debuggerKey, FROM_DEBUGGER, personKey } from "./input-event-fixtures";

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

function mouseUp(button: string): MouseInputEvent {
  const mouse: MouseInputEvent = { type: "mouseUp", x: 1, y: 2 };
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

interface HarnessClock {
  now: number;
}

function createHarness(clock: HarnessClock, remoteDebuggingOn: boolean) {
  const isRemoteDebuggingOn = (): boolean => remoteDebuggingOn;
  const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  const send = vi.fn((): boolean => false);
  const debugSessions = new BrowserViewDebugSessions({
    onDetached: () => undefined,
    isOnScreen: () => false,
    isPageChanging: () => false,
  });
  const agentFocus = new BrowserViewAgentFocus({
    entries,
    debugSessions,
    getWindow: () => null,
    isRemoteDebuggingOn,
    send,
  });
  const observed: string[] = [];
  const mice: Array<{
    readonly entry: BrowserViewEntry;
    readonly mouse: MouseInputEvent;
  }> = [];
  // The releases the page's density says came without their press.
  const lostPresses = new WeakSet<MouseInputEvent>();
  // The events the page's density sends again itself.
  const taken = new WeakSet<MouseInputEvent>();
  /** Who each event was said to be a press of, in order. */
  const saidPressSender: Array<MouseSender | null> = [];
  const navigations: string[] = [];
  const frameLooks: BrowserViewEntry[] = [];
  /** The presses said to be on an element that holds an embedded page. */
  const framePresses: Array<{
    readonly entry: BrowserViewEntry;
    readonly press: GuestFramePress;
  }> = [];
  const userActivation = new BrowserViewUserActivation(
    () => clock.now,
    isRemoteDebuggingOn,
  );
  // `userActivated` of each status report, as the manager reads it.
  const reports: boolean[] = [];
  const reportedRefusals: BrowserViewEntry[] = [];
  const report = (entry: BrowserViewEntry): void => {
    reports.push(userActivation.isReportingActivatedCommit(entry));
  };
  const throttling = new BrowserViewGuestThrottling();
  const factory = new BrowserViewEntryFactory({
    entries,
    throttling,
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
      reportConnectorRefusal: (entry) => reportedRefusals.push(entry),
    }),
    chords: new BrowserViewChords({
      getWindow: () => null,
      hostPlatform: "darwin",
      send,
    }),
    observePrimaryProfileOrigin: () => undefined,
    setStatus: report,
    emitStatus: report,
    pageZoom: (entry) => entry.webContents.getZoomFactor(),
    requestZoom: () => undefined,
    refreshViewport: () => undefined,
    agentFocus,
    emitFocus: () => undefined,
    closeEntry: () => undefined,
    noteCrashedGuest: () => undefined,
    observeDesktopInput: (_entry, trigger) => observed.push(trigger),
    observeGuestScroll: () => observed.push("scroll"),
    observeGuestTouch: () => undefined,
    takeGuestMouse: (_entry, mouse, pressSender) => {
      saidPressSender.push(pressSender);
      return taken.has(mouse) ? "taken" : "other";
    },
    takeMisroutedPress: (entry, press) => framePresses.push({ entry, press }),
    findClosedFrames: (entry) => frameLooks.push(entry),
    observeGuestMouse: (entry, mouse) => {
      mice.push({ entry, mouse });
      return lostPresses.has(mouse);
    },
    isRemoteDebuggingOn,
    observeNavigation: (_entry, event) => navigations.push(event),
    userActivation,
  });
  const contents = new FakeWebContents();
  const setWindowOpenHandler = vi.spyOn(contents, "setWindowOpenHandler");
  const entry = factory.createFromWebContents(
    "https://example.test",
    identity("agent"),
    "primary",
    "persist:traycer-browser",
    contents,
    null,
  );
  return {
    agentFocus,
    contents,
    debugSessions,
    entry,
    setWindowOpenHandler,
    send,
    observed,
    mice,
    lostPresses,
    taken,
    saidPressSender,
    framePresses,
    frameLooks,
    navigations,
    reports,
    reportedRefusals,
    throttling,
  };
}

/** A tab showing a page, whose hosts are kept as Electron keeps them. */
function createTabWithPage() {
  const h = createHarness({ now: 0 }, false);
  const page = new PageWithHosts();
  vi.spyOn(h.contents, "setBackgroundThrottling").mockImplementation(
    (allowed) => page.setBackgroundThrottling(allowed),
  );
  for (const event of ["did-frame-navigate", "did-fail-provisional-load"]) {
    page.on(event, (...args: unknown[]) => h.contents.emit(event, ...args));
  }
  page.beginLoad();
  page.arrive();
  return { ...h, page };
}

describe("connector return popup refusal", () => {
  it("denies a connector launcher popup and reports the live opener entry", () => {
    const h = createHarness({ now: 0 }, false);
    expect(h.setWindowOpenHandler).toHaveBeenCalledOnce();
    const handler = h.setWindowOpenHandler.mock.calls.at(0)?.[0];
    if (typeof handler !== "function")
      throw new Error("expected a registered popup handler");

    const result = handler({
      url: "https://authn.dev.traycer.ai/api/connector-returns/launch#state=synthetic-test",
      frameName: "_blank",
      features: "",
      disposition: "foreground-tab",
    });

    expect(result).toEqual({ action: "deny" });
    expect(h.reportedRefusals).toHaveLength(1);
    expect(h.reportedRefusals[0]).toBe(h.entry);
    expect(h.send).not.toHaveBeenCalledWith(
      expect.anything(),
      RunnerHostEvent.browserViewOpenTileRequest,
      expect.anything(),
    );
  });
});

describe("BrowserViewEntryFactory", () => {
  it("passes each key on to the page as the person's, or a DevTools client's as an agent's", () => {
    const { contents } = createHarness({ now: 0 }, false);
    const pass = { preventDefault: vi.fn() };

    contents.emit("before-input-event", pass, {
      ...personKey("r", "KeyR"),
      control: true,
    });
    contents.emit("before-input-event", pass, {
      ...debuggerKey("r", "KeyR"),
      control: true,
    });

    expect(contents.menuShortcutsIgnored).toEqual([false, true]);
    expect(pass.preventDefault).not.toHaveBeenCalled();
  });

  it("records the person's Force Reload for its receiving tab off macOS", () => {
    const { contents } = createHarness({ now: 0 }, false);
    const event = { preventDefault: vi.fn() };
    const modifiers = { control: true, shift: true };

    contents.emit("before-input-event", event, {
      ...debuggerKey("R", "KeyR"),
      ...modifiers,
    });
    expect(tabForReloadKey("view.forceReload")).toBeUndefined();

    contents.emit("before-input-event", event, {
      ...personKey("R", "KeyR"),
      ...modifiers,
    });
    expect(tabForReloadKey("view.forceReload")).toBe(
      process.platform === "darwin" ? undefined : contents.id,
    );
  });

  it("passes on as the person's a marked key the agent focus guard vouches it is sending on for them", () => {
    const { agentFocus, contents } = createHarness({ now: 0 }, false);
    const sentOn = { ...debuggerKey("r", "KeyR"), control: true };
    // The guard's own vouching, through `sendHeldKeys`, is
    // `browser-view-agent-focus.test.ts`'s.
    const vouches = vi
      .spyOn(agentFocus, "takePersonsKey")
      .mockReturnValueOnce(true);

    contents.emit("before-input-event", { preventDefault: vi.fn() }, sentOn);

    expect(vouches).toHaveBeenCalledWith(contents, sentOn);
    expect(contents.menuShortcutsIgnored).toEqual([false]);
  });

  it("calls preventDefault exactly when handleGuestMouse drops the press", () => {
    const { agentFocus, contents, observed } = createHarness({ now: 0 }, false);
    const handleGuestMouse = vi.spyOn(agentFocus, "handleGuestMouse");
    handleGuestMouse.mockReturnValueOnce(true);
    handleGuestMouse.mockReturnValueOnce(false);

    expect(deliver(contents, mouseDown("left"))).toBe(1);
    expect(deliver(contents, mouseDown("left"))).toBe(0);
    expect(handleGuestMouse).toHaveBeenCalledTimes(2);
    expect(observed).toEqual(["press"]);
  });

  it("reports each mouse event for the page's density, except a press the agent focus guard drops", () => {
    const { agentFocus, contents, entry, mice } = createHarness(
      { now: 0 },
      false,
    );
    vi.spyOn(agentFocus, "handleGuestMouse").mockReturnValueOnce(true);
    const press = mouseDown("left");
    const move: MouseInputEvent = { type: "mouseMove", x: 3, y: 4 };

    expect(deliver(contents, mouseDown("left"))).toBe(1);
    expect(mice).toEqual([]);
    deliver(contents, press);
    deliver(contents, move);

    expect(mice).toEqual([
      { entry, mouse: press },
      { entry, mouse: move },
    ]);
  });

  it("observes a press and its release for a release whose press never came, and a normal pair once", () => {
    const { contents, lostPresses, observed } = createHarness(
      { now: 0 },
      false,
    );
    const release = mouseUp("left");
    lostPresses.add(release);

    deliver(contents, release);
    expect(observed).toEqual(["press", "release"]);

    deliver(contents, mouseDown("left"));
    deliver(contents, mouseUp("left"));
    expect(observed).toEqual(["press", "release", "press", "release"]);
  });

  it("observes a press and its release once each when the page's density missed the press the guest saw", () => {
    const { contents, lostPresses, observed } = createHarness(
      { now: 0 },
      false,
    );
    const release = mouseUp("left");
    lostPresses.add(release);

    deliver(contents, mouseDown("left"));
    deliver(contents, release);

    expect(observed).toEqual(["press", "release"]);
  });

  it("observes nothing for a release with no press that is not the person's lost one", () => {
    const { contents, observed } = createHarness({ now: 0 }, false);

    deliver(contents, mouseUp("left"));

    expect(observed).toEqual([]);
  });

  it("stops an event the page's density sends again, and hears nothing else of it", () => {
    const { agentFocus, contents, mice, observed, taken } = createHarness(
      { now: 0 },
      false,
    );
    const guard = vi.spyOn(agentFocus, "handleGuestMouse");
    const press = mouseDown("left");
    taken.add(press);

    expect(deliver(contents, press)).toBe(1);

    expect(guard).not.toHaveBeenCalled();
    expect(mice).toEqual([]);
    expect(observed).toEqual([]);
  });

  it.each(["person", "other", null] as const)(
    "tells the page's density who sent a press (%s), and says it of no release",
    (sender) => {
      const { agentFocus, contents, saidPressSender } = createHarness(
        { now: 0 },
        false,
      );
      vi.spyOn(agentFocus, "takePress").mockReturnValue({
        injected: false,
        sender,
      });
      const pass = { preventDefault: vi.fn() };
      const at = { button: "left" as const, x: 1, y: 2 };

      contents.emit("before-mouse-event", pass, { ...at, type: "mouseDown" });
      contents.emit("before-mouse-event", pass, { ...at, type: "mouseUp" });

      expect(saidPressSender).toEqual([sender, null]);
    },
  );

  it("passes on a press the guest's preload reports from its main frame", () => {
    const { contents, entry, framePresses } = createHarness({ now: 0 }, false);
    const press = { button: "left", pressedAt: 1_000, x: 12.5, y: 40 };

    contents.emit(
      "ipc-message",
      { senderFrame: { parent: null } },
      GUEST_FRAME_PRESS_CHANNEL,
      press,
    );

    expect(framePresses).toHaveLength(1);
    expect(framePresses[0]?.entry).toBe(entry);
    expect(framePresses[0]?.press).toEqual(press);
  });

  it.each([
    { what: "a subframe", senderFrame: { parent: {} } },
    { what: "a frame that is gone", senderFrame: null },
    { what: "another channel", channel: GUEST_PROMPT_RELAYED_CHANNEL },
    {
      what: "another button",
      payload: { button: "back", pressedAt: 1_000, x: 1, y: 2 },
    },
    {
      what: "a point that is no number",
      payload: { button: "left", pressedAt: 1_000, x: "1", y: 2 },
    },
    {
      what: "a press with no time",
      payload: { button: "left", x: 1, y: 2 },
    },
    {
      what: "a payload with more in it",
      payload: {
        button: "left",
        pressedAt: 1_000,
        x: 1,
        y: 2,
        registrationId: "agent",
      },
    },
    { what: "no payload", payload: null },
  ])("takes no press from $what", (row) => {
    const { contents, framePresses } = createHarness({ now: 0 }, false);
    const { senderFrame, channel, payload } = {
      senderFrame: { parent: null },
      channel: GUEST_FRAME_PRESS_CHANNEL,
      payload: { button: "left", pressedAt: 1_000, x: 1, y: 2 },
      ...row,
    };

    contents.emit("ipc-message", { senderFrame }, channel, payload);

    expect(framePresses).toEqual([]);
  });

  it("does not observe an injected press as desktop input", () => {
    const { agentFocus, contents, observed } = createHarness({ now: 0 }, false);
    vi.spyOn(agentFocus, "takeInjectedPress").mockReturnValueOnce(true);

    expect(deliver(contents, mouseDown("left"))).toBe(0);
    expect(observed).toEqual([]);

    deliver(contents, mouseDown("left"));
    expect(observed).toEqual(["press"]);
  });

  it("observes no press, wheel or touch as desktop input while the run has a DevTools port open, and still a key", () => {
    const { contents, observed } = createHarness({ now: 0 }, true);

    deliver(contents, mouseDown("left"));
    // `Input.synthesizeScrollGesture` there sends a wheel or a touch unmarked.
    contents.emit("input-event", {}, guestInput("mouseWheel", 0));
    contents.emit("input-event", {}, guestInput("touchStart", 0));
    contents.emit("input-event", {}, guestInput("touchEnd", 0));
    expect(observed).toEqual([]);

    contents.emit(
      "before-input-event",
      { preventDefault: () => undefined },
      personKey("a", "KeyA"),
    );
    expect(observed).toEqual(["keyboard"]);
  });

  it("observes a wheel the person made as desktop input, and none a debugger sent", () => {
    const { contents, observed } = createHarness({ now: 0 }, false);

    contents.emit("input-event", {}, guestInput("mouseWheel", FROM_DEBUGGER));
    contents.emit("input-event", {}, guestInput("gestureScrollBegin", 0));
    expect(observed).toEqual(["scroll"]);

    contents.emit("input-event", {}, guestInput("mouseWheel", 0));
    expect(observed).toEqual(["scroll", "wheel"]);
  });

  it("observes a touch the person made as desktop input, and none a debugger sent", () => {
    const { contents, observed } = createHarness({ now: 0 }, false);

    contents.emit("input-event", {}, guestInput("touchStart", FROM_DEBUGGER));
    contents.emit("input-event", {}, guestInput("touchMove", FROM_DEBUGGER));
    contents.emit("input-event", {}, guestInput("gestureScrollBegin", 0));
    expect(observed).toEqual(["scroll"]);

    contents.emit("input-event", {}, guestInput("touchStart", 0));
    contents.emit("input-event", {}, guestInput("touchEnd", FROM_DEBUGGER));
    expect(observed).toEqual(["scroll", "press"]);
    contents.emit("input-event", {}, guestInput("touchEnd", 0));
    contents.emit("input-event", {}, guestInput("touchEnd", 0));
    expect(observed).toEqual(["scroll", "press", "release"]);
  });

  it("tells the tab's debug session that a scroll began, which a pinch's touch signal can leave out, and apart from it that the scroll steps", () => {
    const { contents, debugSessions, entry } = createHarness({ now: 0 }, false);
    const session = debugSessions.ensure(entry);
    const scrolled = vi.spyOn(session, "notifyTouchScrollStarted");
    const stepped = vi.spyOn(session, "notifyTouchScrollStepped");

    contents.emit(
      "input-event",
      {},
      guestInput("touchScrollStarted", FROM_DEBUGGER),
    );
    expect(scrolled).not.toHaveBeenCalled();
    expect(stepped).toHaveBeenCalledTimes(1);
    contents.emit(
      "input-event",
      {},
      guestInput("gestureScrollBegin", FROM_DEBUGGER),
    );

    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(stepped).toHaveBeenCalledTimes(1);
  });

  it("does not observe a buttonless press as desktop input", () => {
    const { contents, observed } = createHarness({ now: 0 }, false);

    expect(deliver(contents, mouseDown("none"))).toBe(0);
    expect(observed).toEqual([]);
  });

  it("reports a guest frame navigation, and skips an in-place start", () => {
    const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
    const send = (): boolean => false;
    const debugSessions = new BrowserViewDebugSessions({
      onDetached: () => undefined,
      isOnScreen: () => false,
      isPageChanging: () => false,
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
      throttling: new BrowserViewGuestThrottling(),
      annotations,
      find: new BrowserViewFind({ entries, send }),
      popups: new BrowserViewPopups({
        createPopupWindowOptions: () => ({}),
        createPopupWindow: () => {
          throw new Error("popup windows are not created in this test");
        },
        registerPopupWebContents: () => undefined,
        send,
        reportConnectorRefusal: () => undefined,
      }),
      chords: new BrowserViewChords({
        getWindow: () => null,
        hostPlatform: "darwin",
        send,
      }),
      observePrimaryProfileOrigin: () => undefined,
      setStatus: () => undefined,
      emitStatus: () => undefined,
      pageZoom: (entry) => entry.webContents.getZoomFactor(),
      requestZoom: () => undefined,
      refreshViewport: () => undefined,
      agentFocus,
      emitFocus: () => undefined,
      closeEntry: () => undefined,
      noteCrashedGuest: () => undefined,
      observeDesktopInput: () => undefined,
      observeGuestScroll: () => undefined,
      observeGuestTouch: () => undefined,
      observeGuestMouse: () => false,
      takeGuestMouse: () => "other",
      takeMisroutedPress: () => undefined,
      findClosedFrames: () => undefined,
      isRemoteDebuggingOn: () => false,
      observeNavigation: () => undefined,
      userActivation: new BrowserViewUserActivation(
        () => 0,
        () => false,
      ),
    });
    const contents = new FakeWebContents();
    const entry = factory.createFromWebContents(
      "https://example.test",
      identity("agent"),
      "primary",
      "persist:traycer-browser",
      contents,
      null,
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

  it("looks for embedded pages when a subframe commits and when loading stops", () => {
    const { contents, entry, frameLooks } = createHarness({ now: 0 }, false);
    const url = "https://example.test/frame";

    contents.emit("did-frame-navigate", {}, url, 200, "OK", false, 3, 4);
    expect(frameLooks).toEqual([entry]);
    contents.emit("did-stop-loading");

    expect(frameLooks).toEqual([entry, entry]);
  });

  it("reports the top frame's ready for a new document to its captures, not a subframe's or a same-document one", () => {
    const { agentFocus, contents, entry, navigations } = createHarness(
      { now: 0 },
      false,
    );
    const frameReadyToCommit = vi.spyOn(agentFocus, "frameReadyToCommit");
    const url = "https://example.test/";
    const ready = (
      isSameDocument: boolean,
      isMainFrame: boolean,
      processId: number,
    ): void => {
      contents.emit(
        READY_TO_COMMIT_EVENT,
        {},
        url,
        isSameDocument,
        isMainFrame,
        processId,
        1,
      );
    };

    ready(true, true, 2);
    ready(false, false, 3);
    expect(navigations).toEqual([]);

    ready(false, true, 4);

    expect(navigations).toEqual(["ready"]);
    // Agent focus still hears of every new document, an embedded one's too.
    expect(frameReadyToCommit.mock.calls).toEqual([
      [entry, { processId: 3, routingId: 1 }],
      [entry, { processId: 4, routingId: 1 }],
    ]);
  });

  it("reports the top frame's cross-document starts, reloads and commits for its captures, and nothing for a hash change or a subframe", () => {
    const { contents, navigations } = createHarness({ now: 0 }, false);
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

function keyInput(type: "keyDown" | "keyUp", key: string): Input {
  return {
    type,
    key,
    code: key,
    isAutoRepeat: false,
    isComposing: false,
    shift: false,
    control: false,
    alt: false,
    meta: false,
    location: 0,
    modifiers: [],
  };
}

/** Chromium's mark on a key a debugger sent, as Electron passes it on. */
function debuggerKeyDown(key: string): Input {
  const input = keyInput("keyDown", key);
  Reflect.set(input, "_modifiers", 1 << 23);
  return input;
}

describe("BrowserViewEntryFactory userActivated", () => {
  const prevent = { preventDefault: (): void => undefined };

  function activationHarness(remoteDebuggingOn: boolean) {
    const clock: HarnessClock = { now: 1_000 };
    const harness = createHarness(clock, remoteDebuggingOn);
    const { agentFocus, contents, reports } = harness;
    return {
      clock,
      reports,
      /** A press read, one event at a time, as `takePress` reads it. */
      press(reading: { injected: boolean; sender: MouseSender | null }): void {
        vi.spyOn(agentFocus, "takePress").mockReturnValueOnce(reading);
        deliver(contents, mouseDown("left"));
      },
      key(input: Input): void {
        contents.emit("before-input-event", prevent, input);
      },
      emit(event: string, ...args: unknown[]): void {
        contents.emit(event, prevent, ...args);
      },
      /** A main-frame, cross-document navigation, started then committed. */
      navigate(url: string): void {
        contents.emit("did-start-navigation", {}, url, false, true, 1, 2);
        contents.emit("did-navigate", {}, url, 200, "OK");
      },
    };
  }

  const LOCAL = { injected: false, sender: "person" } as const;
  const DISPATCHED = { injected: true, sender: "other" } as const;

  it("marks the commit of a navigation that follows the person's local press", () => {
    const h = activationHarness(false);
    h.press(LOCAL);
    h.clock.now += 400;
    h.navigate("https://example.test/next");

    expect(h.reports).toEqual([true]);
  });

  it("marks only the commit after the local press when dispatched presses interleave", () => {
    const h = activationHarness(false);
    h.press(DISPATCHED);
    h.navigate("https://example.test/agent");
    h.clock.now += 5_000;
    h.press(LOCAL);
    h.navigate("https://example.test/person");
    h.clock.now += 5_000;
    h.press(DISPATCHED);
    h.navigate("https://example.test/viewer");

    expect(h.reports).toEqual([false, true, false]);
  });

  it("never marks a navigation after a dispatched press, key or text", () => {
    const h = activationHarness(false);
    h.press(DISPATCHED);
    h.navigate("https://example.test/press");
    // `Input.dispatchKeyEvent` reaches the guest marked as a debugger's.
    h.key(debuggerKeyDown("Enter"));
    h.navigate("https://example.test/key");
    // `Input.insertText` raises no input event the guest seam reads, so the
    // navigation after it has nothing to follow.
    h.navigate("https://example.test/text");

    expect(h.reports).toEqual([false, false, false]);
  });

  it("never marks a navigation after a press with no exact reading", () => {
    const h = activationHarness(false);
    // An unguarded window, or an unmarked press still in flight to the guest.
    h.press({ injected: false, sender: null });
    h.navigate("https://example.test/next");

    expect(h.reports).toEqual([false]);
  });

  it("marks nothing while remote debugging is on, a press or a key", () => {
    const h = activationHarness(true);
    h.press(LOCAL);
    h.navigate("https://example.test/press");
    h.key(keyInput("keyDown", "Enter"));
    h.navigate("https://example.test/key");

    expect(h.reports).toEqual([false, false]);
  });

  it("marks a navigation after a key-down, but not after Escape, a lone modifier or a key-up", () => {
    const h = activationHarness(false);
    h.key(keyInput("keyDown", "Escape"));
    h.navigate("https://example.test/escape");
    h.key(keyInput("keyDown", "Shift"));
    h.navigate("https://example.test/modifier");
    h.key(keyInput("keyUp", "Enter"));
    h.navigate("https://example.test/key-up");
    h.key(keyInput("keyDown", "Enter"));
    h.navigate("https://example.test/enter");

    expect(h.reports).toEqual([false, false, false, true]);
  });

  it("never marks a navigation after a wheel, a move or a release", () => {
    const h = activationHarness(false);
    h.emit("input-event", { type: "mouseWheel" });
    h.emit("input-event", { type: "gestureScrollBegin" });
    h.emit("before-mouse-event", { type: "mouseMove", x: 1, y: 2 });
    h.emit("before-mouse-event", {
      type: "mouseUp",
      x: 1,
      y: 2,
      button: "left",
    });
    h.navigate("https://example.test/next");

    expect(h.reports).toEqual([false]);
  });

  it("never marks a navigation that starts after the window", () => {
    const h = activationHarness(false);
    h.press(LOCAL);
    h.clock.now += 1_001;
    h.navigate("https://example.test/late");

    expect(h.reports).toEqual([false]);
  });

  it("never marks a subframe or a same-document navigation", () => {
    const h = activationHarness(false);
    h.press(LOCAL);
    h.emit("did-start-navigation", "https://example.test/frame", false, false);
    h.emit("did-navigate-in-page", "https://example.test/#hash", true);
    h.emit("did-start-navigation", "https://example.test/#two", true, true);
    h.emit("did-navigate-in-page", "https://example.test/#two", true);

    expect(h.reports).toEqual([false, false]);
  });

  it("marks only the first of two navigations one press is followed by", () => {
    const h = activationHarness(false);
    h.press(LOCAL);
    h.navigate("https://example.test/first");
    h.clock.now += 200;
    h.navigate("https://example.test/second");

    expect(h.reports).toEqual([true, false]);
  });

  it("marks one commit for each activated start, and no later report", () => {
    const h = activationHarness(false);
    h.press(LOCAL);
    h.navigate("https://example.test/next");
    h.emit("did-navigate", "https://example.test/again", 200, "OK");

    expect(h.reports).toEqual([true, false]);
  });
});

describe("BrowserViewEntryFactory pages that arrive after a reader changed", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rests a page that started under a command and arrived after it", () => {
    const h = createTabWithPage();
    const command = h.throttling.hold(h.entry);
    h.page.beginLoad();
    command.release();

    h.page.arrive();
    h.page.hideWindow();

    expect(h.page.isBackground()).toBe(true);
  });

  it("rests an iframe that started under a command and arrived after it", () => {
    const h = createTabWithPage();
    const command = h.throttling.hold(h.entry);
    h.page.beginFrameLoad();
    command.release();

    h.page.arriveInFrame();
    h.page.hideWindow();

    expect(h.page.isFrameBackground()).toBe(true);
  });

  it("draws a page that arrives in a hidden window until its last reader ends", () => {
    const h = createTabWithPage();
    const command = h.throttling.hold(h.entry);
    const stream = h.throttling.hold(h.entry);
    h.page.hideWindow();
    h.page.beginLoad();
    command.release();

    h.page.arrive();

    expect(h.page.isBackground()).toBe(false);
    stream.release();
    expect(h.page.isBackground()).toBe(true);
  });

  it("draws a page whose reader started while it was on its way to a hidden window", () => {
    const h = createTabWithPage();
    h.page.hideWindow();
    h.page.beginLoad();
    h.throttling.hold(h.entry);

    h.page.arrive();

    expect(h.page.isBackground()).toBe(false);
  });

  it("draws an error page that arrives in a hidden window until its reader ends", () => {
    const h = createTabWithPage();
    h.page.hideWindow();
    const stream = h.throttling.hold(h.entry);
    h.page.beginLoad();

    h.page.arriveAsErrorPage();

    expect(h.page.isBackground()).toBe(false);
    stream.release();
    expect(h.page.isBackground()).toBe(true);
  });

  it("rests a page that arrives while the copy that puts the tab to sleep is pending", async () => {
    vi.useFakeTimers();
    const h = createTabWithPage();
    h.page.hideWindow();
    h.contents.deferCaptures = true;
    const firstCopy = Promise.withResolvers<never>();
    vi.spyOn(h.contents, "capturePage").mockReturnValueOnce(firstCopy.promise);
    const rest = new BrowserViewGuestRest({
      drawHolds: new BrowserViewDrawHolds(() => false),
      throttling: h.throttling,
      holdWindowDrawing: () => ({ release: () => undefined }),
      pickReset: () => "copy",
    });
    const command = h.throttling.hold(h.entry);
    h.page.beginLoad();
    command.release();
    rest.afterHandBack(h.entry);
    h.page.beginCopy();

    h.page.arrive();
    // The page it was copying is gone, so that copy fails and a second is made.
    h.page.endCopy();
    firstCopy.reject(new Error("The page is gone"));
    await vi.advanceTimersByTimeAsync(GUEST_RESET_RETRY_MS);
    h.page.beginCopy();
    h.contents.resolveNextCapture(Uint8Array.from([1]));
    h.page.endCopy();
    await vi.advanceTimersByTimeAsync(0);

    expect(h.page.isBackground()).toBe(true);
  });
});
