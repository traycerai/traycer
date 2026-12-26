import { describe, expect, it, vi } from "vitest";
import { FIELD_SAMPLE } from "../../manager/__tests__/input-event-fixtures";
import type { BrowserCdpInputCommand } from "../../manager/browser-view-agent-focus";
import { TEXT_NOT_TYPED_MESSAGE } from "../typed-word";
import {
  commandKey,
  createHarness,
  createHarnessWith,
} from "./browser-debug-session-test-support";
import type {
  BrowserDebugSessionHarness,
  FakeDebugger,
} from "./browser-debug-session-test-support";

vi.mock("../../app/logger", () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
  },
  describeLogError: (err: unknown) => String(err),
}));

const ROOT_TARGET = { kind: "root" } as const;
const ROOT_FRAME_ID = "root-frame";
const DEVICE_METRICS = {
  kind: "cdpSetDeviceMetricsOverride",
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  mobile: true,
} as const;
const PHONE_DENSITY = {
  width: 390,
  height: 844,
  deviceScaleFactor: 2.5,
  scale: 2.5,
  boxScale: 2.5,
} as const;

async function recordRootFrame(
  harness: BrowserDebugSessionHarness,
  rootFrameId: string,
): Promise<void> {
  harness.webContents.debugger.responses.set("Page.getFrameTree", {
    frameTree: {
      frame: {
        id: rootFrameId,
        url: "https://example.com",
        loaderId: "loader-0",
      },
      childFrames: [
        {
          frame: {
            id: "frame-1",
            parentId: rootFrameId,
            url: "https://example.com/frame",
          },
        },
      ],
    },
  });
  await expect(
    harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
  ).resolves.toEqual({
    kind: "cdpGetFrameTree",
    ok: true,
    frames: [
      {
        frameId: rootFrameId,
        parentFrameId: null,
        url: "https://example.com",
      },
      {
        frameId: "frame-1",
        parentFrameId: rootFrameId,
        url: "https://example.com/frame",
      },
    ],
  });
}

function frameTarget(frameId: string, parentFrameId: string) {
  return { kind: "frame" as const, frameId, parentFrameId };
}

async function establishOopif(
  harness: BrowserDebugSessionHarness,
): Promise<void> {
  const browserDebugger = harness.webContents.debugger;
  browserDebugger.responses.set("Target.getTargets", {
    targetInfos: [{ targetId: "frame-1", type: "iframe" }],
  });
  browserDebugger.responses.set("Target.attachToTarget", {
    sessionId: "child-1",
  });
  await harness.session.acquire().ready();
  await recordRootFrame(harness, ROOT_FRAME_ID);
  await expect(
    harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpInsertText",
      text: "prime-oopif",
    }),
  ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
}

async function recordNestedOopifFrame(
  harness: BrowserDebugSessionHarness,
): Promise<void> {
  const browserDebugger = harness.webContents.debugger;
  browserDebugger.responses.set(commandKey("Page.getFrameTree", "child-1"), {
    frameTree: {
      frame: {
        id: "frame-1",
        parentId: ROOT_FRAME_ID,
        url: "https://example.com/frame",
      },
      childFrames: [
        {
          frame: {
            id: "frame-2",
            parentId: "frame-1",
            url: "https://example.com/frame/nested",
          },
        },
      ],
    },
  });
  await expect(
    harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpGetFrameTree",
    }),
  ).resolves.toEqual({
    kind: "cdpGetFrameTree",
    ok: true,
    frames: [
      {
        frameId: "frame-1",
        parentFrameId: ROOT_FRAME_ID,
        url: "https://example.com/frame",
      },
      {
        frameId: "frame-2",
        parentFrameId: "frame-1",
        url: "https://example.com/frame/nested",
      },
    ],
  });
}

/** Document `document` of the root page, with its one frame. */
function documentTree(document: number) {
  return {
    frameTree: {
      frame: {
        id: ROOT_FRAME_ID,
        url: `https://example.com/${document}`,
        loaderId: `loader-${document}`,
      },
      childFrames: [
        {
          frame: {
            id: `frame-${document + 1}`,
            parentId: ROOT_FRAME_ID,
            url: `https://example.com/${document}/frame`,
          },
        },
      ],
    },
  };
}

function documentFrames(document: number) {
  return [
    {
      frameId: ROOT_FRAME_ID,
      parentFrameId: null,
      url: `https://example.com/${document}`,
    },
    {
      frameId: `frame-${document + 1}`,
      parentFrameId: ROOT_FRAME_ID,
      url: `https://example.com/${document}/frame`,
    },
  ];
}

function navigateRoot(browserDebugger: FakeDebugger, document: number): void {
  browserDebugger.emitMessage(
    "Page.frameNavigated",
    { frame: documentTree(document).frameTree.frame },
    undefined,
  );
}

/**
 * The page navigates during each of its first `navigations` root tree reads,
 * and the reply to such a read is `repliesBehind` documents old.
 */
function navigateDuringReads(
  browserDebugger: FakeDebugger,
  navigations: number,
  repliesBehind: number,
): void {
  let reads = 0;
  browserDebugger.onSendCommand = ({ method }) => {
    if (method !== "Page.getFrameTree") return;
    reads += 1;
    const navigates = reads <= navigations;
    if (navigates) navigateRoot(browserDebugger, reads);
    browserDebugger.responses.set(
      "Page.getFrameTree",
      documentTree(navigates ? reads - repliesBehind : navigations),
    );
  };
}

function frameTreeReads(browserDebugger: FakeDebugger): number {
  return browserDebugger.commands.filter(
    ({ method }) => method === "Page.getFrameTree",
  ).length;
}

/** Resolves once a device-metrics set reaches the debugger. */
function metricsSetSent(browserDebugger: FakeDebugger): Promise<void> {
  return new Promise((resolve) => {
    browserDebugger.onSendCommand = (command) => {
      if (command.method !== "Emulation.setDeviceMetricsOverride") return;
      browserDebugger.onSendCommand = null;
      resolve();
    };
  });
}

describe("BrowserDebugSession curated CDP dispatch", () => {
  it("resolves a refused gesture command with a failure", async () => {
    const harness = createHarness();
    await harness.session.acquire().ready();

    await expect(
      harness.session.dispatchAround(
        ROOT_TARGET,
        { kind: "cdpDropTouchSelectionHandle" },
        harness.session.inputResetCount(),
        (send) => send(1),
        () => "the page changed",
      ),
    ).resolves.toEqual({
      kind: "cdpDropTouchSelectionHandle",
      ok: false,
      error: { kind: "cdp_error", message: "the page changed", code: null },
    });
  });

  it("dispatches curated touch input through the leased debugger session", async () => {
    const harness = createHarness();
    const lease = harness.session.acquire();
    await lease.ready();

    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpDispatchTouchEvent",
        type: "touchStart",
        touchPoints: [{ x: 12, y: 24, id: 7 }],
        modifiers: null,
        timestamp: null,
        frameDocument: null,
      }),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    expect(harness.webContents.debugger.commands).toContainEqual(
      expect.objectContaining({
        method: "Input.dispatchTouchEvent",
        params: {
          type: "touchStart",
          touchPoints: [{ x: 12, y: 24, id: 0 }],
        },
      }),
    );

    lease.release();
  });

  it("settles domain enable when the root debugger detaches", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.deferResponse("Page.enable", undefined);

    const enabling = harness.session.acquire().ready();
    await vi.waitFor(() => {
      expect(browserDebugger.commands).toContainEqual({
        method: "Page.enable",
        params: {},
        sessionId: undefined,
      });
    });
    browserDebugger.emitDetach("target closed");

    await expect(enabling).rejects.toThrow(
      "Browser debugger detached while enabling",
    );
    browserDebugger.resolveResponse("Page.enable", undefined, {});
  });

  it("lets a remote capture's own session end without failing an agent's frame-tree read", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    const frameTree = browserDebugger.responses.get("Page.getFrameTree");
    browserDebugger.deferResponse("Page.getFrameTree", undefined);
    const read = harness.session.dispatch(ROOT_TARGET, {
      kind: "cdpGetFrameTree",
    });
    await vi.waitFor(() =>
      expect(
        browserDebugger.commands.filter(
          (command) => command.method === "Page.getFrameTree",
        ),
      ).toHaveLength(2),
    );

    harness.session.claimSession("capture-1");
    browserDebugger.emitMessage(
      "Page.frameNavigated",
      { frame: { id: ROOT_FRAME_ID, url: "https://example.com/next" } },
      "capture-1",
    );
    browserDebugger.emitMessage(
      "Target.detachedFromTarget",
      { sessionId: "capture-1" },
      undefined,
    );
    browserDebugger.resolveResponse("Page.getFrameTree", undefined, frameTree);

    await expect(read).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: true,
    });
  });

  it("fails a command whose route changed while around waited, without sending it", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await harness.session.acquire().ready();
    let entered!: () => void;
    const enteredGate = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = harness.session.dispatchAround(
      ROOT_TARGET,
      { kind: "cdpInsertText", text: "stale" },
      harness.session.inputResetCount(),
      async (send) => {
        entered();
        await gate;
        return send(1);
      },
      () => null,
    );
    await enteredGate;
    browserDebugger.emitDetach("target closed");
    await harness.session.acquire().ready();
    release();

    await expect(pending).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "Browser target route changed before command dispatch.",
      },
    });
    expect(
      browserDebugger.commands.some(
        (command) => command.method === "Input.insertText",
      ),
    ).toBe(false);
  });

  it("refuses a command its sender refuses by the time around sends it, and sends nothing", async () => {
    const harness = createHarness();
    await harness.session.acquire().ready();
    const browserDebugger = harness.webContents.debugger;
    let entered!: () => void;
    const enteredGate = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let refusal: string | null = null;
    const pending = harness.session.dispatchAround(
      ROOT_TARGET,
      {
        kind: "cdpDispatchPointerEvent",
        type: "mousePressed",
        x: 1,
        y: 2,
        button: "left",
        buttons: 1,
        modifiers: 0,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
        frameDocument: {
          captureGeneration: 1,
          navigationGeneration: 2,
          viewGeneration: null,
        },
      },
      harness.session.inputResetCount(),
      async (send) => {
        entered();
        await gate;
        return send(1);
      },
      () => refusal,
    );
    await enteredGate;

    refusal = "the page changed";
    release();

    await expect(pending).resolves.toEqual({
      kind: "cdpDispatchPointerEvent",
      ok: false,
      error: { kind: "cdp_error", message: "the page changed", code: null },
    });
    expect(
      browserDebugger.commands.some(
        (command) => command.method === "Input.dispatchMouseEvent",
      ),
    ).toBe(false);
  });

  it("refuses input reset during around before sending the command", async () => {
    const harness = createHarness();
    vi.spyOn(harness.session, "isReady").mockReturnValue(true);
    const browserDebugger = harness.webContents.debugger;
    let entered!: () => void;
    const enteredGate = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = harness.session.dispatchAround(
      ROOT_TARGET,
      { kind: "cdpInsertText", text: "stale-input" },
      harness.session.inputResetCount(),
      async (send) => {
        entered();
        await gate;
        return send(1);
      },
      () => null,
    );
    await enteredGate;

    harness.session.renewAttachment();
    release();

    await expect(pending).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "not_attached",
        message: "The tab's input was reset before this was sent.",
      },
    });
    expect(
      browserDebugger.commands.some(
        (command) => command.method === "Input.insertText",
      ),
    ).toBe(false);
  });

  it("replays a root device metrics override after attachment renewal", async () => {
    const harness = createHarness();
    const lease = harness.session.acquire();
    await lease.ready();
    await expect(
      harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS),
    ).resolves.toEqual({ kind: "cdpSetDeviceMetricsOverride", ok: true });
    const renewalStart = harness.webContents.debugger.commands.length;

    harness.session.renewAttachment();
    await lease.ready();

    expect(
      harness.webContents.debugger.commands
        .slice(renewalStart)
        .filter(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        ),
    ).toEqual([
      {
        method: "Emulation.setDeviceMetricsOverride",
        params: {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        },
        sessionId: undefined,
      },
    ]);
    lease.release();
  });

  it("does not replay a set answered after a clear", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    browserDebugger.deferResponse(
      "Emulation.setDeviceMetricsOverride",
      undefined,
    );
    const sent = metricsSetSent(browserDebugger);
    const setting = harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    await sent;
    await expect(harness.session.clearDeviceMetricsOverride()).resolves.toBe(
      true,
    );
    browserDebugger.resolveResponse(
      "Emulation.setDeviceMetricsOverride",
      undefined,
      {},
    );
    await expect(setting).resolves.toEqual({
      kind: "cdpSetDeviceMetricsOverride",
      ok: true,
    });

    const renewalStart = browserDebugger.commands.length;
    harness.session.renewAttachment();
    await lease.ready();
    expect(
      browserDebugger.commands
        .slice(renewalStart)
        .some(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        ),
    ).toBe(false);
    lease.release();
  });

  it("replays the newest device metrics set when answers arrive out of order", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    browserDebugger.deferResponse(
      "Emulation.setDeviceMetricsOverride",
      undefined,
    );
    const sentA = metricsSetSent(browserDebugger);
    const settingA = harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    await sentA;
    const metricsB = { ...DEVICE_METRICS, width: 412 };
    await expect(
      harness.session.dispatch(ROOT_TARGET, metricsB),
    ).resolves.toEqual({
      kind: "cdpSetDeviceMetricsOverride",
      ok: true,
    });
    browserDebugger.resolveResponse(
      "Emulation.setDeviceMetricsOverride",
      undefined,
      {},
    );
    await settingA;

    const renewalStart = browserDebugger.commands.length;
    harness.session.renewAttachment();
    await lease.ready();
    expect(
      browserDebugger.commands
        .slice(renewalStart)
        .filter(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        ),
    ).toEqual([
      {
        method: "Emulation.setDeviceMetricsOverride",
        params: { width: 412, height: 844, deviceScaleFactor: 2, mobile: true },
        sessionId: undefined,
      },
    ]);
    lease.release();
  });

  it("replays an older set that succeeds after a newer set fails", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    browserDebugger.deferResponse(
      "Emulation.setDeviceMetricsOverride",
      undefined,
    );
    const sentA = metricsSetSent(browserDebugger);
    const settingA = harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    await sentA;

    const metricsB = { ...DEVICE_METRICS, width: 412 };
    browserDebugger.failures.set(
      "Emulation.setDeviceMetricsOverride",
      new Error("newer metrics set failed"),
    );
    const sentB = metricsSetSent(browserDebugger);
    const settingB = harness.session.dispatch(ROOT_TARGET, metricsB);
    await sentB;
    browserDebugger.failures.delete("Emulation.setDeviceMetricsOverride");
    await expect(settingB).resolves.toMatchObject({
      kind: "cdpSetDeviceMetricsOverride",
      ok: false,
    });

    browserDebugger.resolveResponse(
      "Emulation.setDeviceMetricsOverride",
      undefined,
      {},
    );
    await expect(settingA).resolves.toEqual({
      kind: "cdpSetDeviceMetricsOverride",
      ok: true,
    });

    const renewalStart = browserDebugger.commands.length;
    harness.session.renewAttachment();
    await lease.ready();
    expect(
      browserDebugger.commands
        .slice(renewalStart)
        .filter(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        ),
    ).toEqual([
      {
        method: "Emulation.setDeviceMetricsOverride",
        params: {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        },
        sessionId: undefined,
      },
    ]);
    lease.release();
  });

  it("does not replay a metrics set answered after the last lease is released", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    // Keeps the attachment, so the set is answered on it after the release.
    const bareLease = harness.session.acquireBare();
    const lease = harness.session.acquire();
    await lease.ready();
    browserDebugger.deferResponse(
      "Emulation.setDeviceMetricsOverride",
      undefined,
    );
    const sent = metricsSetSent(browserDebugger);
    const setting = harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    await sent;
    lease.release();
    browserDebugger.resolveResponse(
      "Emulation.setDeviceMetricsOverride",
      undefined,
      {},
    );
    await expect(setting).resolves.toEqual({
      kind: "cdpSetDeviceMetricsOverride",
      ok: true,
    });

    const nextLease = harness.session.acquire();
    await nextLease.ready();
    const replayStart = browserDebugger.commands.length;
    harness.session.renewAttachment();
    await nextLease.ready();
    expect(
      browserDebugger.commands
        .slice(replayStart)
        .some(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        ),
    ).toBe(false);
    nextLease.release();
    bareLease.release();
  });

  it("replays an answered metrics set when no later write supersedes it", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);

    const renewalStart = browserDebugger.commands.length;
    harness.session.renewAttachment();
    await lease.ready();
    expect(
      browserDebugger.commands
        .slice(renewalStart)
        .filter(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        ),
    ).toHaveLength(1);
    lease.release();
  });

  it("does not replay an override cleared while detached", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    const afterOverride = browserDebugger.commands.length;
    browserDebugger.emitDetach("target closed");

    await expect(harness.session.clearDeviceMetricsOverride()).resolves.toBe(
      false,
    );
    harness.session.renewAttachment();
    await lease.ready();

    expect(
      browserDebugger.commands
        .slice(afterOverride)
        .some(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        ),
    ).toBe(false);
    lease.release();
  });

  it("sends and awaits a clear after replay while enable is pending", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    const renewalStart = browserDebugger.commands.length;
    browserDebugger.deferResponse("Page.enable", undefined);
    browserDebugger.deferResponse(
      "Emulation.clearDeviceMetricsOverride",
      undefined,
    );

    harness.session.renewAttachment();
    let enableSettled = false;
    const enabling = lease.ready().then(() => {
      enableSettled = true;
    });
    expect(
      browserDebugger.commands
        .slice(renewalStart)
        .some((command) => command.method === "Page.enable"),
    ).toBe(true);

    let clearSettled = false;
    const clearing = harness.session
      .clearDeviceMetricsOverride()
      .then((sent) => {
        clearSettled = true;
        return sent;
      });
    const renewedCommands = browserDebugger.commands.slice(renewalStart);
    const replayIndex = renewedCommands.findIndex(
      (command) => command.method === "Emulation.setDeviceMetricsOverride",
    );
    const clearIndex = renewedCommands.findIndex(
      (command) => command.method === "Emulation.clearDeviceMetricsOverride",
    );
    expect(replayIndex).toBeGreaterThanOrEqual(0);
    expect(clearIndex).toBeGreaterThan(replayIndex);
    expect(clearSettled).toBe(false);
    expect(enableSettled).toBe(false);

    browserDebugger.resolveResponse(
      "Emulation.clearDeviceMetricsOverride",
      undefined,
      {},
    );
    await expect(clearing).resolves.toBe(true);
    expect(clearSettled).toBe(true);
    expect(enableSettled).toBe(false);
    browserDebugger.resolveResponse("Page.enable", undefined, {});
    await enabling;
    expect(enableSettled).toBe(true);
    lease.release();
  });

  it("clears metrics on a bare attachment after a sibling enable command fails", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    const bareLease = harness.session.acquireBare();
    await bareLease.ready();
    browserDebugger.failures.set(
      "Runtime.enable",
      new Error("Runtime enable failed"),
    );
    const renewalStart = browserDebugger.commands.length;

    harness.session.renewAttachment();

    await expect(lease.ready()).rejects.toThrow("Runtime enable failed");
    expect(browserDebugger.isAttached()).toBe(true);
    await expect(harness.session.clearDeviceMetricsOverride()).resolves.toBe(
      true,
    );
    expect(
      browserDebugger.commands
        .slice(renewalStart)
        .some(
          (command) =>
            command.method === "Emulation.clearDeviceMetricsOverride",
        ),
    ).toBe(true);
    lease.release();
    bareLease.release();
  });

  it("keeps a lease ready when replaying device metrics fails", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    browserDebugger.failures.set(
      "Emulation.setDeviceMetricsOverride",
      new Error("Metrics replay failed"),
    );
    const renewalStart = browserDebugger.commands.length;

    harness.session.renewAttachment();

    await expect(lease.ready()).resolves.toBeUndefined();
    expect(
      browserDebugger.commands
        .slice(renewalStart)
        .some(
          (command) => command.method === "Emulation.setDeviceMetricsOverride",
        ),
    ).toBe(true);
    lease.release();
  });

  it("fails the enable when replaying the phone density is refused", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);
    browserDebugger.failures.set(
      "Emulation.setDeviceMetricsOverride",
      new Error("Density replay failed"),
    );

    const lease = harness.session.acquire();

    await expect(lease.ready()).rejects.toThrow("Density replay failed");
    expect(harness.session.isReady()).toBe(false);
    lease.release();
  });

  interface FittedPage {
    readonly contentWidth: number;
    /** Its viewport tag's `content`, or null when it has no tag. */
    readonly tag: string | null;
    scale: number;
  }

  /**
   * A tab held only by a bare lease, over a page that answers as Chromium was
   * measured to: a size fits a page that isn't zoomed in to the view, setting
   * the scale sets it, and resetting it changes nothing.
   */
  async function tabShowing(page: FittedPage) {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquireBare();
    await lease.ready();
    browserDebugger.onSendCommand = ({ method, params }) => {
      if (browserDebugger.failures.has(method)) return;
      if (method === "Emulation.setDeviceMetricsOverride" && page.scale <= 1)
        page.scale = Math.min(
          page.scale,
          Number(params["width"]) / page.contentWidth,
        );
      if (method === "Emulation.setPageScaleFactor")
        page.scale = Number(params["pageScaleFactor"]);
      if (method === "Page.getLayoutMetrics")
        browserDebugger.responses.set(method, {
          cssVisualViewport: { scale: page.scale },
        });
      if (method === "Runtime.evaluate") {
        // Runs what the app sends, so its pattern reads the tag.
        const run = new Function("document", `return ${params["expression"]}`);
        const tags = page.tag === null ? [] : [{ content: page.tag }];
        browserDebugger.responses.set(method, {
          result: { value: run({ querySelectorAll: () => tags }) },
        });
      }
    };
    const hold = (width: number, height: number): Promise<void> =>
      harness.session.setViewportDensityOverride({
        ...PHONE_DENSITY,
        width,
        height,
      });
    return { harness, browserDebugger, hold };
  }

  const PHONE_TAG = "width=device-width,initial-scale=1";

  /** 440 px of content on a page made for phones. */
  const widePage = (): FittedPage => ({
    contentWidth: 440,
    tag: PHONE_TAG,
    scale: 1,
  });

  it.each([
    { page: "440 px of content", content: 440, tag: PHONE_TAG, scale: 1 },
    { page: "a 900 px table", content: 900, tag: PHONE_TAG, scale: 1 },
    {
      page: "no initial scale",
      content: 440,
      tag: "width=device-width",
      scale: 402 / 440,
    },
    { page: "no phone tag", content: 980, tag: null, scale: 402 / 980 },
    {
      page: "its own scale of 0.8",
      content: 600,
      tag: "initial-scale = 0.8",
      scale: 0.8,
    },
  ])(
    "shows a page with $page at the scale it loads with on the phone",
    async ({ content, tag, scale }) => {
      const page = { contentWidth: content, tag, scale: 1 };
      const tab = await tabShowing(page);

      await tab.hold(402, 874);

      expect(page.scale).toBeCloseTo(scale);
    },
  );

  it("keeps the person's zoom when the phone turns or gets lower", async () => {
    const page = widePage();
    const tab = await tabShowing(page);
    await tab.hold(402, 874);
    page.scale = 2;

    await tab.hold(874, 402);
    await tab.hold(874, 300);

    expect(page.scale).toBe(2);
  });

  it("keeps a page the person zoomed in before the takeover at its scale", async () => {
    const page = { ...widePage(), scale: 2 };
    const tab = await tabShowing(page);

    await tab.hold(402, 874);

    expect(page.scale).toBe(2);
  });

  it.each([
    {
      when: "the page's scale can't be read",
      arrange: (browserDebugger: FakeDebugger) => {
        browserDebugger.failures.set(
          "Page.getLayoutMetrics",
          new Error("No metrics"),
        );
      },
      meanwhile: () => undefined,
    },
    {
      when: "the tag can't be read",
      arrange: (browserDebugger: FakeDebugger) => {
        browserDebugger.failures.set("Runtime.evaluate", new Error("No tag"));
      },
      meanwhile: () => undefined,
    },
    {
      when: "setting the scale is refused",
      arrange: (browserDebugger: FakeDebugger) => {
        browserDebugger.failures.set(
          "Emulation.setPageScaleFactor",
          new Error("Refused"),
        );
      },
      meanwhile: () => undefined,
    },
    {
      when: "the page changes while its scale is read",
      arrange: (browserDebugger: FakeDebugger) => {
        browserDebugger.deferResponse("Page.getLayoutMetrics", undefined);
      },
      meanwhile: (session: BrowserDebugSessionHarness["session"]) =>
        session.notifyDocumentCommitted(),
    },
  ])(
    "completes a phone's takeover when $when",
    async ({ arrange, meanwhile }) => {
      const page = widePage();
      const tab = await tabShowing(page);
      arrange(tab.browserDebugger);

      const takeover = tab.hold(402, 874);
      meanwhile(tab.harness.session);

      await expect(takeover).resolves.toBeUndefined();
      expect(page.scale).toBeCloseTo(402 / 440);
    },
  );

  it("leaves the page's scale alone when the phone goes while it is read", async () => {
    const tab = await tabShowing(widePage());
    tab.browserDebugger.deferResponse("Page.getLayoutMetrics", undefined);
    const takeover = tab.hold(402, 874);

    await tab.harness.session.setViewportDensityOverride(null);
    tab.browserDebugger.resolveResponse("Page.getLayoutMetrics", undefined, {
      cssVisualViewport: { scale: 402 / 440 },
    });
    await takeover;

    expect(
      tab.browserDebugger.commands.map((command) => command.method),
    ).not.toContain("Emulation.setPageScaleFactor");
  });

  it("still undoes the fit when the phone's size changes while its scale is read", async () => {
    const tab = await tabShowing(widePage());
    tab.browserDebugger.deferResponse("Page.getLayoutMetrics", undefined);
    const takeover = tab.hold(402, 874);

    await tab.hold(402, 700);
    tab.browserDebugger.resolveResponse("Page.getLayoutMetrics", undefined, {
      cssVisualViewport: { scale: 402 / 440 },
    });
    await takeover;

    expect(
      tab.browserDebugger.commands
        .filter(({ method }) => method === "Emulation.setPageScaleFactor")
        .map(({ params }) => params),
    ).toEqual([{ pageScaleFactor: 1 }]);
  });

  it("undoes the fit again when the debugger re-attaches during a hold", async () => {
    const page = { contentWidth: 900, tag: PHONE_TAG, scale: 1 };
    const tab = await tabShowing(page);
    await tab.hold(402, 874);
    expect(page.scale).toBeCloseTo(1);

    tab.browserDebugger.emitDetach("target closed");
    const reattached = tab.harness.session.acquire();
    await reattached.ready();

    expect(page.scale).toBeCloseTo(1);
    reattached.release();
  });

  it("leaves the page's scale alone when initial-scale is not a finite number", async () => {
    const page = {
      contentWidth: 440,
      tag: "width=device-width,initial-scale=.",
      scale: 1,
    };
    const tab = await tabShowing(page);

    await tab.hold(402, 874);

    expect(page.scale).toBeCloseTo(402 / 440);
    expect(
      tab.browserDebugger.commands.map((command) => command.method),
    ).not.toContain("Emulation.setPageScaleFactor");
  });

  it("clears a phone density set over another client's attachment", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.attached = true;
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);
    const afterSet = browserDebugger.commands.length;

    await harness.session.setViewportDensityOverride(null);

    expect(browserDebugger.commands.slice(afterSet)).toEqual([
      {
        method: "Emulation.clearDeviceMetricsOverride",
        params: {},
        sessionId: undefined,
      },
    ]);
  });

  it("puts an agent's metrics back when a phone density clears over another client's attachment", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);
    await harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
    // Another client takes the debugger before this session enables again.
    browserDebugger.emitDetach("target closed");
    browserDebugger.attached = true;
    const afterTakeover = browserDebugger.commands.length;

    await harness.session.setViewportDensityOverride(null);

    expect(browserDebugger.commands.slice(afterTakeover)).toEqual([
      {
        method: "Emulation.setDeviceMetricsOverride",
        params: {
          width: 390,
          height: 844,
          deviceScaleFactor: 2,
          mobile: true,
        },
        sessionId: undefined,
      },
    ]);
    lease.release();
  });

  /** A phone density whose clear was refused once, the debugger still attached. */
  async function refusedDensityClear() {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    // Another client's attachment, so no detach of ours takes the override.
    browserDebugger.attached = true;
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);
    browserDebugger.failures.set(
      "Emulation.clearDeviceMetricsOverride",
      new Error("Clear refused"),
    );
    await expect(
      harness.session.setViewportDensityOverride(null),
    ).rejects.toThrow("Clear refused");
    browserDebugger.failures.delete("Emulation.clearDeviceMetricsOverride");
    const refused = browserDebugger.commands.length;
    return {
      session: harness.session,
      release: () => lease.release(),
      dispose: () => harness.session.dispose(),
      clearsSinceRefusal: () =>
        browserDebugger.commands
          .slice(refused)
          .filter(
            (command) =>
              command.method === "Emulation.clearDeviceMetricsOverride",
          ).length,
    };
  }

  it.each(["release", "dispose"] as const)(
    "sends a refused phone density clear again on %s",
    async (end) => {
      const refused = await refusedDensityClear();

      refused[end]();

      expect(refused.clearsSinceRefusal()).toBe(1);
    },
  );

  it("sends a refused phone density clear again on the next clear, and then owes none", async () => {
    const refused = await refusedDensityClear();

    await refused.session.setViewportDensityOverride(null);
    expect(refused.clearsSinceRefusal()).toBe(1);

    refused.release();
    expect(refused.clearsSinceRefusal()).toBe(1);
  });

  it("owes no phone density clear when the debugger detached under it", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.attached = true;
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);
    browserDebugger.detachBeforeFailure = true;
    browserDebugger.failures.set(
      "Emulation.clearDeviceMetricsOverride",
      new Error("Target closed"),
    );
    await expect(
      harness.session.setViewportDensityOverride(null),
    ).rejects.toThrow("Target closed");
    browserDebugger.failures.delete("Emulation.clearDeviceMetricsOverride");

    browserDebugger.attached = true;
    const lease = harness.session.acquire();
    await lease.ready();
    const beforeRelease = browserDebugger.commands.length;
    lease.release();

    expect(
      browserDebugger.commands
        .slice(beforeRelease)
        .map((command) => command.method),
    ).not.toContain("Emulation.clearDeviceMetricsOverride");
  });

  /**
   * The last lease goes while another client holds the debugger. Returns once
   * the clear that release sent has been answered, or with it still pending.
   */
  async function densityReleasedOnAnotherClient(
    answer: "refused" | "cleared" | "pending",
  ) {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.attached = true;
    const lease = harness.session.acquire();
    await lease.ready();
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);
    if (answer === "refused") {
      browserDebugger.failures.set(
        "Emulation.clearDeviceMetricsOverride",
        new Error("Clear refused"),
      );
    }
    if (answer === "pending") {
      browserDebugger.deferResponse(
        "Emulation.clearDeviceMetricsOverride",
        undefined,
      );
    }
    const sendCommand = browserDebugger.sendCommand.bind(browserDebugger);
    let releaseClear: Promise<unknown> | null = null;
    const spy = vi
      .spyOn(browserDebugger, "sendCommand")
      .mockImplementation((method, params, sessionId) => {
        const sent = sendCommand(method, params, sessionId);
        if (method === "Emulation.clearDeviceMetricsOverride") {
          releaseClear = sent;
        }
        return sent;
      });
    lease.release();
    spy.mockRestore();
    browserDebugger.failures.delete("Emulation.clearDeviceMetricsOverride");
    // Waited on after the session's own handler was attached to it.
    const answered = () => Promise.allSettled([releaseClear]);
    if (answer !== "pending") await answered();
    const released = browserDebugger.commands.length;
    return {
      session: harness.session,
      refusePendingClear: async () => {
        browserDebugger.rejectResponse(
          "Emulation.clearDeviceMetricsOverride",
          undefined,
          new Error("Clear refused"),
        );
        await answered();
      },
      clearsSinceRelease: () =>
        browserDebugger.commands
          .slice(released)
          .filter(
            (command) =>
              command.method === "Emulation.clearDeviceMetricsOverride",
          ).length,
    };
  }

  it.each(["acquire", "acquireBare"] as const)(
    "sends a density clear refused at the last release again when the next lease from %s is ready",
    async (acquire) => {
      const released = await densityReleasedOnAnotherClient("refused");

      await released.session[acquire]().ready();

      expect(released.clearsSinceRelease()).toBe(1);
    },
  );

  it.each(["acquire", "acquireBare"] as const)(
    "sends no further clear on the next lease from %s when the release cleared the density",
    async (acquire) => {
      const released = await densityReleasedOnAnotherClient("cleared");

      await released.session[acquire]().ready();

      expect(released.clearsSinceRelease()).toBe(0);
    },
  );

  it("sends a density clear again when it is refused after the next lease is ready", async () => {
    const released = await densityReleasedOnAnotherClient("pending");
    await released.session.acquire().ready();

    await released.refusePendingClear();

    expect(released.clearsSinceRelease()).toBe(1);
  });

  it("sends no further clear when an old one is refused after the next lease set its own density", async () => {
    const released = await densityReleasedOnAnotherClient("pending");
    await released.session.acquire().ready();
    await released.session.setViewportDensityOverride(PHONE_DENSITY);

    await released.refusePendingClear();

    expect(released.clearsSinceRelease()).toBe(0);
  });

  it("inherits a same-process frame route without attaching a child target", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [],
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    expect(
      browserDebugger.commands
        .filter(
          ({ method, sessionId }) =>
            sessionId === undefined && method.endsWith(".enable"),
        )
        .map(({ method }) => method),
    ).toEqual([
      "Page.enable",
      "Runtime.enable",
      "Network.enable",
      "DOM.enable",
    ]);
    expect(
      browserDebugger.commands.some(
        ({ method }) => method === "Target.setAutoAttach",
      ),
    ).toBe(false);

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "same-process",
      }),
    ).resolves.toEqual({
      kind: "cdpInsertText",
      ok: true,
    });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "same-process" },
      sessionId: undefined,
    });
    expect(
      browserDebugger.commands.some(
        ({ method }) => method === "Target.attachToTarget",
      ),
    ).toBe(false);
  });

  it("records a frame attached after the last frame-tree snapshot", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    browserDebugger.emitMessage(
      "Page.frameAttached",
      { frameId: "late-frame", parentFrameId: ROOT_FRAME_ID },
      undefined,
    );

    await expect(
      harness.session.dispatch(frameTarget("late-frame", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "late-frame",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "late-frame" },
      sessionId: undefined,
    });
  });

  it("routes nested same-process frames from an OOPIF tree through its child session", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);
    await recordNestedOopifFrame(harness);

    await expect(
      harness.session.dispatch(frameTarget("frame-2", "frame-1"), {
        kind: "cdpInsertText",
        text: "nested-oopif",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "nested-oopif" },
      sessionId: "child-1",
    });
    expect(
      browserDebugger.commands.filter(
        ({ method }) => method === "Target.attachToTarget",
      ),
    ).toHaveLength(1);
  });

  it("attaches and enables an OOPIF before dispatching into it", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "child-1",
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "oopif",
      }),
    ).resolves.toEqual({
      kind: "cdpInsertText",
      ok: true,
    });
    expect(
      browserDebugger.commands
        .filter(({ sessionId }) => sessionId === "child-1")
        .map(({ method }) => method),
    ).toEqual([
      "Page.enable",
      "Runtime.enable",
      "Network.enable",
      "DOM.enable",
      "Input.insertText",
    ]);

    browserDebugger.emitMessage(
      "Target.detachedFromTarget",
      { sessionId: "child-1" },
      undefined,
    );
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });
    await harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpInsertText",
      text: "after-detach",
    });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "after-detach" },
      sessionId: undefined,
    });
  });

  it("keeps a child attachment when Page.enable emits its initial navigation", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "child-1",
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    browserDebugger.onSendCommand = ({ method, sessionId }) => {
      if (method !== "Page.enable" || sessionId !== "child-1") return;
      browserDebugger.emitMessage(
        "Page.frameNavigated",
        {
          frame: {
            id: "frame-1",
            parentId: ROOT_FRAME_ID,
            url: "https://example.com/frame-ready",
          },
        },
        "child-1",
      );
    };

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "during-enable",
      }),
    ).resolves.toMatchObject({ kind: "cdpInsertText", ok: false });

    browserDebugger.onSendCommand = null;
    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "after-enable",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "after-enable" },
      sessionId: "child-1",
    });
    expect(
      browserDebugger.commands.some(
        ({ method }) => method === "Target.detachFromTarget",
      ),
    ).toBe(false);
  });

  it("rejects an OOPIF whose claimed parent is not recorded", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    await expect(
      harness.session.dispatch(frameTarget("frame-1", "unknown-parent"), {
        kind: "cdpInsertText",
        text: "invalid",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-1: expected parent root-frame, received unknown-parent.",
      },
    });
    expect(
      browserDebugger.commands.some(
        ({ method }) => method === "Target.attachToTarget",
      ),
    ).toBe(false);
  });

  it("does not resurrect a frame detached while target discovery is pending", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    browserDebugger.onSendCommand = ({ method }) => {
      if (method !== "Target.getTargets") return;
      browserDebugger.emitMessage(
        "Page.frameDetached",
        { frameId: "frame-1" },
        undefined,
      );
    };

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "stale",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-1: frame is not present in the recorded tree.",
      },
    });
    expect(
      browserDebugger.commands.some(
        ({ method }) => method === "Target.attachToTarget",
      ),
    ).toBe(false);
  });

  it("shares one explicit attach request across concurrent commands for an OOPIF", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "child-1",
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    const results = await Promise.all([
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "first",
      }),
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "second",
      }),
    ]);

    expect(results).toEqual([
      { kind: "cdpInsertText", ok: true },
      { kind: "cdpInsertText", ok: true },
    ]);
    expect(
      browserDebugger.commands.filter(
        ({ method }) => method === "Target.attachToTarget",
      ),
    ).toHaveLength(1);
    expect(
      browserDebugger.commands.filter(
        ({ method }) => method === "Target.getTargets",
      ),
    ).toHaveLength(1);
    expect(
      browserDebugger.commands
        .filter(
          ({ method, sessionId }) =>
            method === "Input.insertText" && sessionId === "child-1",
        )
        .map(({ params }) => params.text),
    ).toEqual(["first", "second"]);
  });

  it("retires an OOPIF attachment invalidated by root navigation", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "stale-child",
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    browserDebugger.onSendCommand = ({ method }) => {
      if (method !== "Target.attachToTarget") return;
      browserDebugger.emitMessage(
        "Page.frameNavigated",
        { frame: { id: "next-root", url: "https://example.com/next" } },
        undefined,
      );
    };

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "stale",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-1: frame is not present in the recorded tree.",
      },
    });
    expect(browserDebugger.commands).toContainEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: "stale-child" },
      sessionId: undefined,
    });
  });

  it("does not retain a child detached before its attach response resolves", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "detached-child",
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    browserDebugger.onSendCommand = ({ method }) => {
      if (method !== "Target.attachToTarget") return;
      browserDebugger.emitMessage(
        "Target.detachedFromTarget",
        { sessionId: "detached-child" },
        undefined,
      );
    };

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "stale",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "Child debugger session ended while enabling",
      },
    });

    browserDebugger.onSendCommand = null;
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "replacement-child",
    });
    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "fresh",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "fresh" },
      sessionId: "replacement-child",
    });
  });

  it("settles a pending child attach when the root debugger detaches", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.deferResponse("Target.attachToTarget", undefined);
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    const pending = harness.session.dispatch(
      frameTarget("frame-1", ROOT_FRAME_ID),
      {
        kind: "cdpInsertText",
        text: "stale",
      },
    );
    await vi.waitFor(() => {
      expect(browserDebugger.commands).toContainEqual({
        method: "Target.attachToTarget",
        params: { targetId: "frame-1", flatten: true },
        sessionId: undefined,
      });
    });
    browserDebugger.emitDetach("target closed");

    await expect(pending).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "not_attached",
        message: "Browser debugger detached while enabling",
      },
    });
    await harness.session.acquire().ready();
    browserDebugger.resolveResponse("Target.attachToTarget", undefined, {
      sessionId: "late-child",
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(browserDebugger.commands).not.toContainEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: "late-child" },
      sessionId: undefined,
    });
  });

  it("waits for child detach completion before replacing an OOPIF attachment", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);
    browserDebugger.deferResponse("Target.detachFromTarget", undefined);
    browserDebugger.responses.set("Page.getFrameTree", {
      frameTree: {
        frame: {
          id: "next-root",
          url: "https://example.com/replaced",
        },
        childFrames: [
          {
            frame: {
              id: "frame-1",
              parentId: "next-root",
              url: "https://example.com/frame-replaced",
            },
          },
        ],
      },
    });
    await expect(
      harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
    ).resolves.toMatchObject({ kind: "cdpGetFrameTree", ok: true });
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "replacement-child",
    });

    const replacement = harness.session.dispatch(
      frameTarget("frame-1", "next-root"),
      {
        kind: "cdpInsertText",
        text: "replacement",
      },
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(
      browserDebugger.commands.filter(
        ({ method }) => method === "Target.attachToTarget",
      ),
    ).toHaveLength(1);

    browserDebugger.resolveResponse("Target.detachFromTarget", undefined, {});
    await expect(replacement).resolves.toEqual({
      kind: "cdpInsertText",
      ok: true,
    });
    expect(browserDebugger.commands).toContainEqual({
      method: "Target.attachToTarget",
      params: { targetId: "frame-1", flatten: true },
      sessionId: undefined,
    });
    expect(
      browserDebugger.commands.filter(
        ({ method }) => method === "Target.attachToTarget",
      ),
    ).toHaveLength(2);
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "replacement" },
      sessionId: "replacement-child",
    });
    const detachIndex = browserDebugger.commands.findIndex(
      ({ method }) => method === "Target.detachFromTarget",
    );
    const attachIndices = browserDebugger.commands.flatMap(
      ({ method }, index) =>
        method === "Target.attachToTarget" ? [index] : [],
    );
    expect(detachIndex).toBeLessThan(attachIndices[1]);
  });

  it("settles child retirement when the root debugger detaches", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);
    browserDebugger.deferResponse("Target.detachFromTarget", undefined);
    browserDebugger.responses.set("Page.getFrameTree", {
      frameTree: {
        frame: { id: "next-root", url: "https://example.com/replaced" },
        childFrames: [
          {
            frame: {
              id: "frame-1",
              parentId: "next-root",
              url: "https://example.com/frame-replaced",
            },
          },
        ],
      },
    });
    await harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" });

    const pending = harness.session.dispatch(
      frameTarget("frame-1", "next-root"),
      {
        kind: "cdpInsertText",
        text: "replacement",
      },
    );
    await vi.waitFor(() => {
      expect(browserDebugger.commands).toContainEqual({
        method: "Target.detachFromTarget",
        params: { sessionId: "child-1" },
        sessionId: undefined,
      });
    });
    browserDebugger.emitDetach("target closed");

    await expect(pending).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: { kind: "not_attached" },
    });
    browserDebugger.resolveResponse("Target.detachFromTarget", undefined, {});
  });

  it("does not route inherited descendants through a detached OOPIF session", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);
    await recordNestedOopifFrame(harness);

    browserDebugger.emitMessage(
      "Target.detachedFromTarget",
      { sessionId: "child-1" },
      undefined,
    );
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });

    await expect(
      harness.session.dispatch(frameTarget("frame-2", "frame-1"), {
        kind: "cdpInsertText",
        text: "after-detach",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "after-detach" },
      sessionId: undefined,
    });
    expect(
      browserDebugger.commands.some(
        ({ method, params, sessionId }) =>
          method === "Input.insertText" &&
          sessionId === "child-1" &&
          params.text === "after-detach",
      ),
    ).toBe(false);
  });

  it("retires a late child attachment after disposal", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.attached = true;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "late-child",
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    browserDebugger.onSendCommand = ({ method }) => {
      if (method === "Target.attachToTarget") harness.session.dispose();
    };

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "stale",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: { kind: "not_attached" },
    });
    expect(browserDebugger.commands).toContainEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: "late-child" },
      sessionId: undefined,
    });
  });

  it("releases an established child session on root navigation", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "child-1",
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    await harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpInsertText",
      text: "before-navigation",
    });

    browserDebugger.emitMessage(
      "Page.frameNavigated",
      { frame: { id: "next-root", url: "https://example.com/next" } },
      undefined,
    );

    expect(browserDebugger.commands).toContainEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: "child-1" },
      sessionId: undefined,
    });
  });

  it("preserves an established OOPIF session across navigation and drops only descendants", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);
    await recordNestedOopifFrame(harness);

    browserDebugger.emitMessage(
      "Page.frameNavigated",
      {
        frame: {
          id: "frame-1",
          parentId: ROOT_FRAME_ID,
          url: "https://example.com/frame-next",
        },
      },
      "child-1",
    );

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "after-navigation",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "after-navigation" },
      sessionId: "child-1",
    });
    expect(
      browserDebugger.commands.filter(
        ({ method }) =>
          method === "Target.attachToTarget" ||
          method === "Target.detachFromTarget",
      ),
    ).toHaveLength(1);
    await expect(
      harness.session.dispatch(frameTarget("frame-2", "frame-1"), {
        kind: "cdpInsertText",
        text: "stale-descendant",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-2: frame is not present in the recorded tree.",
      },
    });
  });

  it("ignores a Page.frameNavigated event from an unrelated child session", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);

    browserDebugger.emitMessage(
      "Page.frameNavigated",
      {
        frame: {
          id: "frame-1",
          parentId: ROOT_FRAME_ID,
          url: "https://example.com/forged",
        },
      },
      "unrelated-child",
    );

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "authorized-route",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "authorized-route" },
      sessionId: "child-1",
    });
    expect(
      browserDebugger.commands.some(
        ({ method }) => method === "Target.detachFromTarget",
      ),
    ).toBe(false);
  });

  it("ignores a Page.frameDetached event from an unrelated child session", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);

    browserDebugger.emitMessage(
      "Page.frameDetached",
      { frameId: "frame-1" },
      "unrelated-child",
    );

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "authorized-route",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "authorized-route" },
      sessionId: "child-1",
    });
  });

  it("releases an established child while preserving an external root debugger", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.attached = true;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "child-1",
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    await harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpInsertText",
      text: "before-dispose",
    });

    harness.session.dispose();

    expect(browserDebugger.attached).toBe(true);
    expect(browserDebugger.commands).toContainEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: "child-1" },
      sessionId: undefined,
    });
  });

  it("retires a child that fails domain setup and can resolve it again", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "child-1",
    });
    browserDebugger.failures.set(
      commandKey("DOM.enable", "child-1"),
      new Error("DOM unavailable"),
    );
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "first",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: { kind: "cdp_error", message: "DOM unavailable" },
    });
    expect(browserDebugger.commands).toContainEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: "child-1" },
      sessionId: undefined,
    });

    browserDebugger.failures.clear();
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "child-2",
    });
    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "second",
      }),
    ).resolves.toEqual({
      kind: "cdpInsertText",
      ok: true,
    });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "second" },
      sessionId: "child-2",
    });
  });

  it("rejects a stale frame route whose parent identity changed", async () => {
    const harness = createHarness();
    harness.webContents.debugger.responses.set("Target.getTargets", {
      targetInfos: [],
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    await harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpInsertText",
      text: "initial",
    });

    await expect(
      harness.session.dispatch(frameTarget("frame-1", "other-parent"), {
        kind: "cdpInsertText",
        text: "stale",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-1: expected parent root-frame, received other-parent.",
      },
    });
  });

  it("invalidates logical frame routes when the root frame navigates", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    await harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpInsertText",
      text: "before-navigation",
    });

    browserDebugger.emitMessage(
      "Page.frameNavigated",
      { frame: { id: "next-root", url: "https://example.com/next" } },
      "",
    );

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "stale-parent",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-1: frame is not present in the recorded tree.",
      },
    });
    await recordRootFrame(harness, "next-root");
    await expect(
      harness.session.dispatch(frameTarget("frame-1", "next-root"), {
        kind: "cdpInsertText",
        text: "fresh-parent",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
  });

  it("reads a frame tree again when its reply is of the document the page left during the read", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    const readsBefore = frameTreeReads(browserDebugger);
    navigateDuringReads(browserDebugger, 1, 1);

    await expect(
      harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
    ).resolves.toEqual({
      kind: "cdpGetFrameTree",
      ok: true,
      frames: documentFrames(1),
    });
    expect(frameTreeReads(browserDebugger) - readsBefore).toBe(2);
    await expect(
      harness.session.dispatch(frameTarget("frame-2", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "fresh",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "stale",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-1: frame is not present in the recorded tree.",
      },
    });
  });

  it("uses at once a frame tree of the document the page reached during the read", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await harness.session.acquire().ready();
    navigateDuringReads(browserDebugger, 1, 0);

    await expect(
      harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
    ).resolves.toEqual({
      kind: "cdpGetFrameTree",
      ok: true,
      frames: documentFrames(1),
    });
    expect(frameTreeReads(browserDebugger)).toBe(1);
  });

  it("keeps reading a page that navigates during every read until a reply is of its document", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await harness.session.acquire().ready();
    navigateDuringReads(browserDebugger, 12, 1);

    await expect(
      harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
    ).resolves.toEqual({
      kind: "cdpGetFrameTree",
      ok: true,
      frames: documentFrames(12),
    });
    expect(frameTreeReads(browserDebugger)).toBe(13);
  });

  it("uses a frame tree during whose read an iframe attached to the same document", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });
    await harness.session.acquire().ready();
    navigateRoot(browserDebugger, 1);
    const tree = documentTree(1);
    const withIframe = {
      frameTree: {
        ...tree.frameTree,
        childFrames: [
          ...tree.frameTree.childFrames,
          {
            frame: {
              id: "late-frame",
              parentId: ROOT_FRAME_ID,
              url: "https://example.com/late",
            },
          },
        ],
      },
    };
    browserDebugger.onSendCommand = ({ method }) => {
      if (method !== "Page.getFrameTree") return;
      browserDebugger.emitMessage(
        "Page.frameAttached",
        { frameId: "late-frame", parentFrameId: ROOT_FRAME_ID },
        undefined,
      );
      browserDebugger.responses.set("Page.getFrameTree", withIframe);
    };

    await expect(
      harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
    ).resolves.toMatchObject({ kind: "cdpGetFrameTree", ok: true });
    expect(frameTreeReads(browserDebugger)).toBe(1);
    await expect(
      harness.session.dispatch(frameTarget("late-frame", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "late",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
  });

  /** A root tree names the frames of its own process: never an embed. */
  const TREE_WITHOUT_EMBED = {
    frameTree: {
      frame: {
        id: ROOT_FRAME_ID,
        url: "https://example.com",
        loaderId: "loader-0",
      },
      childFrames: [
        {
          frame: {
            id: "late-frame",
            parentId: ROOT_FRAME_ID,
            url: "https://example.com/late",
          },
        },
      ],
    },
  };

  /** Reads the root tree, with `duringRead` happening before the reply. */
  async function readRootTreeWithoutEmbed(
    harness: BrowserDebugSessionHarness,
    duringRead: (browserDebugger: FakeDebugger) => void,
  ): Promise<void> {
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Page.getFrameTree", TREE_WITHOUT_EMBED);
    browserDebugger.onSendCommand = ({ method }) => {
      if (method !== "Page.getFrameTree") return;
      duringRead(browserDebugger);
    };
    await expect(
      harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
    ).resolves.toMatchObject({ kind: "cdpGetFrameTree", ok: true });
    browserDebugger.onSendCommand = null;
  }

  function sent(browserDebugger: FakeDebugger, method: string): number {
    return browserDebugger.commands.filter(
      (command) => command.method === method,
    ).length;
  }

  it.each([
    {
      name: "an embedded page",
      record: (_harness: BrowserDebugSessionHarness): Promise<void> =>
        Promise.resolve(),
      target: frameTarget("frame-1", ROOT_FRAME_ID),
    },
    {
      name: "a frame inside an embedded page",
      record: recordNestedOopifFrame,
      target: frameTarget("frame-2", "frame-1"),
    },
  ])(
    "keeps $name's own session when a frame attaches during a root frame-tree read",
    async ({ record, target }) => {
      const harness = createHarness();
      const browserDebugger = harness.webContents.debugger;
      await establishOopif(harness);
      await record(harness);

      await readRootTreeWithoutEmbed(harness, (during) =>
        during.emitMessage(
          "Page.frameAttached",
          { frameId: "late-frame", parentFrameId: ROOT_FRAME_ID },
          undefined,
        ),
      );

      await expect(
        harness.session.dispatch(target, {
          kind: "cdpInsertText",
          text: "after",
        }),
      ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
      expect(browserDebugger.commands).toContainEqual({
        method: "Input.insertText",
        params: { text: "after" },
        sessionId: "child-1",
      });
      expect(sent(browserDebugger, "Target.attachToTarget")).toBe(1);
      expect(sent(browserDebugger, "Target.detachFromTarget")).toBe(0);
    },
  );

  it.each([
    {
      name: "that is removed during the read",
      duringRead: (browserDebugger: FakeDebugger): void =>
        browserDebugger.emitMessage(
          "Page.frameDetached",
          { frameId: "frame-1" },
          undefined,
        ),
    },
    {
      name: "of a document replaced during the read",
      duringRead: (browserDebugger: FakeDebugger): void => {
        navigateRoot(browserDebugger, 1);
        browserDebugger.responses.set("Page.getFrameTree", documentTree(1));
      },
    },
    {
      name: "that an undisturbed read does not name",
      duringRead: (_browserDebugger: FakeDebugger): void => undefined,
    },
  ])("drops an embedded page $name", async ({ duringRead }) => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);

    await readRootTreeWithoutEmbed(harness, duringRead);

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "gone",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-1: frame is not present in the recorded tree.",
      },
    });
    expect(sent(browserDebugger, "Target.detachFromTarget")).toBe(1);
  });

  it.each([
    {
      name: "the debugger detaching",
      interrupt: (
        harness: BrowserDebugSessionHarness,
        _refuse: (reason: string) => void,
      ) => harness.webContents.debugger.emitDetach("target closed"),
      error: {
        kind: "not_attached",
        message: "Browser target route changed before command dispatch.",
      },
    },
    {
      name: "a refusal",
      interrupt: (
        _harness: BrowserDebugSessionHarness,
        refuse: (reason: string) => void,
      ) => refuse("the page changed"),
      error: { kind: "cdp_error", message: "the page changed" },
    },
  ])(
    "does not read a frame tree again after $name between two reads",
    async ({ interrupt, error }) => {
      const harness = createHarness();
      const browserDebugger = harness.webContents.debugger;
      await harness.session.acquire().ready();
      navigateDuringReads(browserDebugger, 1, 1);
      let attempts = 0;
      let refusal: string | null = null;

      await expect(
        harness.session.dispatchAround(
          ROOT_TARGET,
          { kind: "cdpGetFrameTree" },
          harness.session.inputResetCount(),
          (send) => {
            attempts += 1;
            if (attempts === 2) {
              interrupt(harness, (reason) => {
                refusal = reason;
              });
            }
            return send(1);
          },
          () => refusal,
        ),
      ).resolves.toMatchObject({ kind: "cdpGetFrameTree", ok: false, error });
      expect(attempts).toBe(2);
      expect(frameTreeReads(browserDebugger)).toBe(1);
    },
  );

  it("does not read a frame tree again once the tab's input was reset", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    // Someone else's attachment: a renewal resets input and leaves it in place.
    browserDebugger.attach("1.3");
    await harness.session.acquire().ready();
    navigateDuringReads(browserDebugger, 1, 1);
    const navigate = browserDebugger.onSendCommand;
    browserDebugger.onSendCommand = (command) => {
      navigate?.(command);
      if (command.method === "Page.getFrameTree") {
        harness.session.renewAttachment();
      }
    };

    await expect(
      harness.session.dispatchAround(
        ROOT_TARGET,
        { kind: "cdpGetFrameTree" },
        harness.session.inputResetCount(),
        (send) => send(1),
        () => null,
      ),
    ).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: false,
      error: {
        kind: "not_attached",
        message: "The tab's input was reset before this was sent.",
      },
    });
    expect(frameTreeReads(browserDebugger)).toBe(1);
  });

  it("fails a child session's frame-tree read whose frames change during it", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);
    await recordNestedOopifFrame(harness);
    const commandsBefore = browserDebugger.commands.length;
    browserDebugger.onSendCommand = ({ method }) => {
      if (method !== "Page.getFrameTree") return;
      browserDebugger.emitMessage(
        "Page.frameAttached",
        { frameId: "frame-3", parentFrameId: "frame-1" },
        "child-1",
      );
    };

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpGetFrameTree",
      }),
    ).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "Browser target route changed before command dispatch.",
      },
    });
    expect(
      browserDebugger.commands
        .slice(commandsBefore)
        .filter(({ method }) => method === "Page.getFrameTree"),
    ).toHaveLength(1);
  });

  it("rejects a cyclic frame parent graph at the Page.getFrameTree boundary", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });
    browserDebugger.responses.set("Page.getFrameTree", {
      frameTree: {
        frame: { id: ROOT_FRAME_ID, url: "https://example.com" },
        childFrames: [
          {
            frame: {
              id: "frame-1",
              parentId: "frame-2",
              url: "https://example.com/frame-1",
            },
            childFrames: [
              {
                frame: {
                  id: "frame-2",
                  parentId: "frame-1",
                  url: "https://example.com/frame-2",
                },
              },
            ],
          },
        ],
      },
    });
    await harness.session.acquire().ready();

    await expect(
      harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
    ).resolves.toMatchObject({
      kind: "cdpGetFrameTree",
      ok: false,
      error: {
        kind: "cdp_error",
        message: expect.stringMatching(/cyclic|cycle/i),
      },
    });
  });

  it("does not dispatch through a cached route invalidated before send", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);
    await harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpInsertText",
      text: "prime-route",
    });
    const insertCount = browserDebugger.commands.filter(
      ({ method }) => method === "Input.insertText",
    ).length;

    const pending = harness.session.dispatch(
      frameTarget("frame-1", ROOT_FRAME_ID),
      {
        kind: "cdpInsertText",
        text: "stale",
      },
    );
    browserDebugger.emitMessage(
      "Page.frameDetached",
      { frameId: "frame-1" },
      undefined,
    );

    await expect(pending).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
      error: {
        kind: "cdp_error",
        message:
          "Cannot resolve frame frame-1: frame is not present in the recorded tree.",
      },
    });
    expect(
      browserDebugger.commands.filter(
        ({ method }) => method === "Input.insertText",
      ),
    ).toHaveLength(insertCount);
  });

  it("classifies a command rejection from actual post-failure attach state", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await harness.session.acquire().ready();
    browserDebugger.failures.set(
      "Page.captureScreenshot",
      new Error("transport rejected"),
    );
    browserDebugger.detachBeforeFailure = true;

    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpCaptureScreenshot",
        format: "png",
        quality: null,
      }),
    ).resolves.toEqual({
      kind: "cdpCaptureScreenshot",
      ok: false,
      error: {
        kind: "not_attached",
        message: "transport rejected",
        code: null,
      },
    });
  });

  it("serializes replacement behind a pending attach and its detach", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.deferResponse("Target.attachToTarget", undefined);
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    const stale = harness.session.dispatch(
      frameTarget("frame-1", ROOT_FRAME_ID),
      {
        kind: "cdpInsertText",
        text: "stale-attach",
      },
    );
    await vi.waitFor(() => {
      expect(
        browserDebugger.commands.filter(
          ({ method }) => method === "Target.attachToTarget",
        ),
      ).toHaveLength(1);
    });

    browserDebugger.responses.set("Page.getFrameTree", {
      frameTree: {
        frame: { id: "replacement-root", url: "https://example.com/replaced" },
        childFrames: [
          {
            frame: {
              id: "frame-1",
              parentId: "replacement-root",
              url: "https://example.com/frame-replaced",
            },
          },
        ],
      },
    });
    await expect(
      harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" }),
    ).resolves.toMatchObject({ kind: "cdpGetFrameTree", ok: true });

    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "current-child",
    });
    const current = harness.session.dispatch(
      frameTarget("frame-1", "replacement-root"),
      {
        kind: "cdpInsertText",
        text: "current-attach",
      },
    );
    let currentSettled = false;
    void current.then(() => {
      currentSettled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(currentSettled).toBe(false);

    browserDebugger.deferResponse("Target.detachFromTarget", undefined);
    browserDebugger.resolveResponse("Target.attachToTarget", undefined, {
      sessionId: "stale-child",
    });
    await vi.waitFor(() => {
      expect(
        browserDebugger.commands.some(
          ({ method }) => method === "Target.detachFromTarget",
        ),
      ).toBe(true);
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(currentSettled).toBe(false);

    browserDebugger.resolveResponse("Target.detachFromTarget", undefined, {});
    await expect(current).resolves.toEqual({
      kind: "cdpInsertText",
      ok: true,
    });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "current-attach" },
      sessionId: "current-child",
    });
    await expect(stale).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
    });
  });

  it("rebuilds attachment-scoped routes after a silent native detach", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);
    browserDebugger.attached = false;

    await expect(
      harness.session.sendCommand("Runtime.evaluate", {}, undefined),
    ).rejects.toThrow("Browser debugger is not ready.");
    expect(browserDebugger.attached).toBe(false);

    await harness.session.acquire().ready();

    expect(browserDebugger.attached).toBe(true);
    expect(
      browserDebugger.commands.filter(
        ({ method, sessionId }) =>
          method === "Page.enable" && sessionId === undefined,
      ),
    ).toHaveLength(2);

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "stale-route",
      }),
    ).resolves.toMatchObject({
      kind: "cdpInsertText",
      ok: false,
    });

    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "child-2",
    });
    await recordRootFrame(harness, ROOT_FRAME_ID);
    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpInsertText",
        text: "fresh-route",
      }),
    ).resolves.toEqual({ kind: "cdpInsertText", ok: true });
    expect(browserDebugger.commands).toContainEqual({
      method: "Input.insertText",
      params: { text: "fresh-route" },
      sessionId: "child-2",
    });
  });

  it("preserves JavaScript undefined separately from JSON null", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await harness.session.acquire().ready();
    browserDebugger.responses.set("Runtime.evaluate", {
      result: { value: undefined },
    });
    const command = {
      kind: "cdpEvaluate" as const,
      expression: "undefined",
      awaitPromise: true,
      returnByValue: true,
      contextId: null,
    };

    await expect(
      harness.session.dispatch(ROOT_TARGET, command),
    ).resolves.toEqual({
      kind: "cdpEvaluate",
      ok: true,
      value: { kind: "undefined" },
      objectId: null,
      exceptionDescription: null,
    });

    browserDebugger.responses.set("Runtime.evaluate", {
      result: { value: null },
    });
    await expect(
      harness.session.dispatch(ROOT_TARGET, command),
    ).resolves.toEqual({
      kind: "cdpEvaluate",
      ok: true,
      value: { kind: "json", value: null },
      objectId: null,
      exceptionDescription: null,
    });
  });

  it("does not replace a child session whose explicit detach failed", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await establishOopif(harness);
    browserDebugger.failures.set(
      "Target.detachFromTarget",
      new Error("detach transport failed"),
    );
    browserDebugger.responses.set("Page.getFrameTree", {
      frameTree: {
        frame: { id: "next-root", url: "https://example.com/next" },
        childFrames: [
          {
            frame: {
              id: "frame-1",
              parentId: "next-root",
              url: "https://example.com/frame-next",
            },
          },
        ],
      },
    });
    await harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" });
    browserDebugger.responses.set("Target.getTargets", {
      targetInfos: [{ targetId: "frame-1", type: "iframe" }],
    });
    browserDebugger.responses.set("Target.attachToTarget", {
      sessionId: "replacement-child",
    });

    await expect(
      harness.session.dispatch(frameTarget("frame-1", "next-root"), {
        kind: "cdpInsertText",
        text: "replacement",
      }),
    ).resolves.toMatchObject({ kind: "cdpInsertText", ok: false });
    expect(
      browserDebugger.commands.filter(
        ({ method }) => method === "Target.attachToTarget",
      ),
    ).toHaveLength(1);
  });

  it("reads a frame tree through a same-process frame route", async () => {
    const harness = createHarness();
    harness.webContents.debugger.responses.set("Target.getTargets", {
      targetInfos: [],
    });
    await harness.session.acquire().ready();
    await recordRootFrame(harness, ROOT_FRAME_ID);

    await expect(
      harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
        kind: "cdpGetFrameTree",
      }),
    ).resolves.toMatchObject({ kind: "cdpGetFrameTree", ok: true });
  });

  it("keeps an in-flight frame command valid when an unrelated sibling navigates", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    browserDebugger.responses.set("Target.getTargets", { targetInfos: [] });
    browserDebugger.responses.set("Page.getFrameTree", {
      frameTree: {
        frame: { id: ROOT_FRAME_ID, url: "https://example.com" },
        childFrames: [
          {
            frame: {
              id: "frame-1",
              parentId: ROOT_FRAME_ID,
              url: "https://example.com/one",
            },
          },
          {
            frame: {
              id: "frame-2",
              parentId: ROOT_FRAME_ID,
              url: "https://example.com/two",
            },
          },
        ],
      },
    });
    await harness.session.acquire().ready();
    await harness.session.dispatch(ROOT_TARGET, { kind: "cdpGetFrameTree" });
    await harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
      kind: "cdpInsertText",
      text: "prime-route",
    });

    const pending = harness.session.dispatch(
      frameTarget("frame-1", ROOT_FRAME_ID),
      {
        kind: "cdpInsertText",
        text: "still-current",
      },
    );
    browserDebugger.emitMessage(
      "Page.frameNavigated",
      {
        frame: {
          id: "frame-2",
          parentId: ROOT_FRAME_ID,
          url: "https://example.com/two-next",
        },
      },
      undefined,
    );

    await expect(pending).resolves.toEqual({
      kind: "cdpInsertText",
      ok: true,
    });
  });

  describe("cdpReload", () => {
    function pageReloads(harness: BrowserDebugSessionHarness): number {
      return harness.webContents.debugger.commands.filter(
        (command) => command.method === "Page.reload",
      ).length;
    }

    it("reloads the guest through its own contents, never as Page.reload", async () => {
      const harness = createHarness();
      await harness.session.acquire().ready();

      await expect(
        harness.session.dispatch(ROOT_TARGET, {
          kind: "cdpReload",
          ignoreCache: false,
        }),
      ).resolves.toEqual({ kind: "cdpReload", ok: true });

      expect(harness.webContents.reloads).toEqual(["reload"]);
      expect(pageReloads(harness)).toBe(0);
    });

    it("bypasses the cache through the guest's own contents when asked", async () => {
      const harness = createHarness();
      await harness.session.acquire().ready();

      await expect(
        harness.session.dispatch(ROOT_TARGET, {
          kind: "cdpReload",
          ignoreCache: true,
        }),
      ).resolves.toEqual({ kind: "cdpReload", ok: true });

      expect(harness.webContents.reloads).toEqual(["reloadIgnoringCache"]);
      expect(pageReloads(harness)).toBe(0);
    });

    it("reloads the guest itself when the command targets an out-of-process frame", async () => {
      const harness = createHarness();
      await establishOopif(harness);

      await expect(
        harness.session.dispatch(frameTarget("frame-1", ROOT_FRAME_ID), {
          kind: "cdpReload",
          ignoreCache: false,
        }),
      ).resolves.toEqual({ kind: "cdpReload", ok: true });

      expect(harness.webContents.reloads).toEqual(["reload"]);
      expect(pageReloads(harness)).toBe(0);
    });

    it("reloads nothing when its sender refuses it by the time around sends it", async () => {
      const harness = createHarness();
      await harness.session.acquire().ready();
      let entered!: () => void;
      const enteredGate = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let refusal: string | null = null;
      const pending = harness.session.dispatchAround(
        ROOT_TARGET,
        { kind: "cdpReload", ignoreCache: false },
        harness.session.inputResetCount(),
        async (send) => {
          entered();
          await gate;
          return send(1);
        },
        () => refusal,
      );
      await enteredGate;

      refusal = "the page changed";
      release();

      await expect(pending).resolves.toEqual({
        kind: "cdpReload",
        ok: false,
        error: { kind: "cdp_error", message: "the page changed", code: null },
      });
      expect(harness.webContents.reloads).toEqual([]);
    });

    it("reloads nothing when the tab's input was reset before it was sent", async () => {
      const harness = createHarness();
      vi.spyOn(harness.session, "isReady").mockReturnValue(true);
      let entered!: () => void;
      const enteredGate = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const pending = harness.session.dispatchAround(
        ROOT_TARGET,
        { kind: "cdpReload", ignoreCache: true },
        harness.session.inputResetCount(),
        async (send) => {
          entered();
          await gate;
          return send(1);
        },
        () => null,
      );
      await enteredGate;

      harness.session.renewAttachment();
      release();

      await expect(pending).resolves.toMatchObject({
        kind: "cdpReload",
        ok: false,
        error: { kind: "not_attached" },
      });
      expect(harness.webContents.reloads).toEqual([]);
    });
  });
});

describe("BrowserDebugSession's phone density on one attachment", () => {
  const SET = "Emulation.setDeviceMetricsOverride";
  const WIDER = { ...PHONE_DENSITY, width: 400 };

  interface PhoneTab {
    readonly harness: BrowserDebugSessionHarness;
    readonly browserDebugger: FakeDebugger;
    readonly ready: () => Promise<void>;
    /** The width of each phone density sent, in order. */
    readonly widthsSent: () => unknown[];
  }

  async function phoneTab(): Promise<PhoneTab> {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    const ready = (): Promise<void> => harness.session.acquire().ready();
    const widthsSent = (): unknown[] =>
      browserDebugger.commands
        .filter(
          (command) =>
            command.method === SET && command.params["scale"] === 2.5,
        )
        .map((command) => command.params["width"]);
    await ready();
    return { harness, browserDebugger, ready, widthsSent };
  }

  it.each([
    {
      after: "a new attachment",
      change: async (tab: PhoneTab): Promise<void> => {
        tab.browserDebugger.emitDetach("external detach");
      },
      widths: [390, 390],
    },
    {
      after: "a different value",
      change: (tab: PhoneTab) =>
        tab.harness.session.setViewportDensityOverride(WIDER),
      widths: [390, 400],
    },
    {
      after: "a set that failed",
      change: async (tab: PhoneTab): Promise<void> => {
        tab.browserDebugger.failures.set(SET, new Error("Refused"));
        await expect(
          tab.harness.session.setViewportDensityOverride(WIDER),
        ).rejects.toThrow("Refused");
        tab.browserDebugger.failures.delete(SET);
      },
      widths: [390, 400, 400],
    },
    {
      after: "a clear and a new set",
      change: async (tab: PhoneTab): Promise<void> => {
        await tab.harness.session.setViewportDensityOverride(null);
        await tab.harness.session.setViewportDensityOverride(PHONE_DENSITY);
      },
      widths: [390, 390],
    },
    {
      after: "an agent's own metrics override",
      change: async (tab: PhoneTab): Promise<void> => {
        await tab.harness.session.dispatch(ROOT_TARGET, DEVICE_METRICS);
      },
      widths: [390, 390],
    },
  ])(
    "sends it once, not again when readied, and again after $after",
    async ({ change, widths }) => {
      const tab = await phoneTab();
      await tab.harness.session.setViewportDensityOverride(PHONE_DENSITY);
      await tab.ready();
      expect(tab.widthsSent()).toEqual([390]);

      await change(tab);
      await tab.ready();
      await tab.ready();

      expect(tab.widthsSent()).toEqual(widths);
    },
  );

  it("sends a density chosen before the debugger was attached once, with the attachment", async () => {
    const harness = createHarness();
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);

    await harness.session.acquire().ready();
    await harness.session.acquire().ready();

    expect(
      harness.webContents.debugger.commands.filter(
        (command) => command.method === SET,
      ),
    ).toHaveLength(1);
  });

  it("sends none of its own for a ready during the enable that sends it", async () => {
    const harness = createHarness();
    const browserDebugger = harness.webContents.debugger;
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);
    browserDebugger.deferResponse(SET, undefined);

    const first = harness.session.acquire().ready();
    const second = harness.session.acquire().ready();
    browserDebugger.resolveResponse(SET, undefined, {});
    await Promise.all([first, second]);

    expect(
      browserDebugger.commands.filter((command) => command.method === SET),
    ).toHaveLength(1);
  });

  it("waits for a set that is in flight, and does not send it twice", async () => {
    const tab = await phoneTab();
    tab.browserDebugger.deferResponse(SET, undefined);
    const set = tab.harness.session.setViewportDensityOverride(PHONE_DENSITY);
    let isReady = false;
    const ready = tab.ready().then(() => {
      isReady = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(isReady).toBe(false);

    tab.browserDebugger.resolveResponse(SET, undefined, {});
    await Promise.all([set, ready]);

    expect(tab.widthsSent()).toEqual([390]);
  });
});

describe("BrowserDebugSession native text", () => {
  async function insertText(options: {
    readonly text: string;
    readonly loading: boolean;
    readonly openWord: string | null;
  }) {
    const { session, webContents } = createHarnessWith({
      interceptFileChooser: () => false,
      isPageChanging: () => options.loading,
    });
    await session.acquire().ready();
    if (options.openWord !== null)
      session.typedWord.replace(options.openWord, "caret", true, false);
    const from = webContents.debugger.commands.length;
    const result = await session.dispatch(ROOT_TARGET, {
      kind: "cdpInsertNativeText",
      text: options.text,
      frameDocument: null,
    });
    const input = webContents.debugger.commands
      .slice(from)
      .filter((command) => command.method.startsWith("Input."))
      .map(({ method, params }) =>
        method === "Input.dispatchKeyEvent"
          ? `${String(params.type)}:${String(params.key)}`
          : `${method}:${String(params.text)}`,
      );
    return { result, input };
  }

  it.each([
    {
      what: "types letters while a load runs",
      loading: true,
      openWord: null,
      input: ["char:n", "char:o"],
    },
    {
      what: "takes an open word back before typing while a load runs",
      loading: true,
      openWord: "n",
      input: ["rawKeyDown:Backspace", "keyUp:Backspace", "char:n", "char:o"],
    },
    {
      what: "inserts the text in one command without a load",
      loading: false,
      openWord: null,
      input: ["Input.insertText:no"],
    },
  ])("$what", async ({ loading, openWord, input }) => {
    await expect(
      insertText({ text: "no", loading, openWord }),
    ).resolves.toEqual({
      result: { kind: "cdpInsertNativeText", ok: true },
      input,
    });
  });

  it("refuses a line break while a load runs and sends nothing", async () => {
    await expect(
      insertText({ text: "a\nb", loading: true, openWord: null }),
    ).resolves.toEqual({
      result: {
        kind: "cdpInsertNativeText",
        ok: false,
        error: {
          kind: "cdp_error",
          message: TEXT_NOT_TYPED_MESSAGE,
          code: null,
        },
      },
      input: [],
    });
  });
});

describe("BrowserDebugSession typing told to the field reports", () => {
  function key(
    type: "rawKeyDown" | "keyUp",
    name: string,
    modifiers: number,
  ): BrowserCdpInputCommand {
    return {
      kind: "cdpDispatchKeyEvent",
      type,
      key: name,
      code: null,
      text: null,
      modifiers,
      unmodifiedText: null,
      windowsVirtualKeyCode: null,
      location: 0,
      isKeypad: false,
      autoRepeat: false,
      commands: [],
    };
  }

  const inputs: ReadonlyArray<{
    readonly what: string;
    readonly command: BrowserCdpInputCommand;
    readonly waits: boolean;
  }> = [
    { what: "a key", command: key("rawKeyDown", "Delete", 0), waits: true },
    { what: "a shortcut", command: key("rawKeyDown", "x", 2), waits: true },
    {
      what: "the key down of a letter",
      command: key("rawKeyDown", "X", 8),
      waits: false,
    },
    {
      what: "inserted text",
      command: { kind: "cdpInsertText", text: "a" },
      waits: true,
    },
    {
      what: "native text",
      command: {
        kind: "cdpInsertNativeText",
        text: "a",
        frameDocument: null,
      },
      waits: true,
    },
    { what: "a key up", command: key("keyUp", "Delete", 0), waits: false },
  ];

  it.each(inputs)(
    "has a report waited for after $what: $waits",
    async ({ command, waits }) => {
      vi.useFakeTimers();
      try {
        const { session } = createHarness();
        await session.acquire().ready();
        session.fieldReports.reported(FIELD_SAMPLE);
        await session.dispatch(ROOT_TARGET, command);
        let answered = false;

        void session.fieldReports.onceTyped().then(() => {
          answered = true;
        });
        await vi.advanceTimersByTimeAsync(0);

        expect(answered).toBe(!waits);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("waits past the report of the first of two native letters", async () => {
    vi.useFakeTimers();
    try {
      const { session } = createHarnessWith({
        interceptFileChooser: () => false,
        isPageChanging: () => true,
      });
      await session.acquire().ready();
      const holds = (sampleSeq: number, text: string) => ({
        ...FIELD_SAMPLE,
        sampleSeq,
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      session.fieldReports.reported(holds(1, "a"));
      await session.dispatch(ROOT_TARGET, {
        kind: "cdpInsertNativeText",
        text: "aa",
        frameDocument: null,
      });
      const answers: unknown[] = [];

      void session.fieldReports.onceTyped().then((answer) => {
        answers.push(answer);
      });
      session.fieldReports.reported(holds(2, "aa"));
      await vi.advanceTimersByTimeAsync(0);
      expect(answers).toEqual([]);
      session.fieldReports.reported(holds(3, "aaa"));
      await vi.advanceTimersByTimeAsync(0);

      expect(answers).toEqual([holds(3, "aaa")]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("has no report waited for after native text the open word already holds", async () => {
    vi.useFakeTimers();
    try {
      const { session } = createHarnessWith({
        interceptFileChooser: () => false,
        isPageChanging: () => true,
      });
      await session.acquire().ready();
      session.fieldReports.reported(FIELD_SAMPLE);
      session.typedWord.replace("a", "caret", true, true);
      await session.dispatch(ROOT_TARGET, {
        kind: "cdpInsertNativeText",
        text: "a",
        frameDocument: null,
      });
      let answered = false;

      void session.fieldReports.onceTyped().then(() => {
        answered = true;
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(answered).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
