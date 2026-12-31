import { describe, expect, it, vi } from "vitest";
import { createHarness } from "./browser-debug-session-test-support";

describe("BrowserDebugSession attachment renewal", () => {
  it("keeps an external STOP fence after the debugger getter fails", async () => {
    const { session, webContents } = createHarness();
    webContents.debugger.attach("1.3");
    const lease = session.acquire();
    await lease.ready();
    const unlisten = session.onBindingCalled(() => undefined);
    const browserDebugger = webContents.debugger;
    let throwOnGetter = true;
    Object.defineProperty(webContents, "debugger", {
      configurable: true,
      get: () => {
        if (throwOnGetter) {
          throw new Error("transient debugger getter failure");
        }
        return browserDebugger;
      },
    });
    const stop = session.stopFieldReader(48, "globalThis.reader.stop()");
    expect(browserDebugger.commands).not.toContainEqual(
      expect.objectContaining({
        method: "Runtime.evaluate",
        params: expect.objectContaining({ contextId: 48 }),
      }),
    );
    expect(throwOnGetter).toBe(true);
    throwOnGetter = false;
    unlisten();
    lease.release();

    browserDebugger.emitDetach("external detach");
    await stop;

    expect(browserDebugger.commands).not.toContainEqual(
      expect.objectContaining({
        method: "Runtime.evaluate",
        params: expect.objectContaining({
          contextId: 48,
          expression: "globalThis.reader.stop()",
        }),
      }),
    );
    session.dispose();
  });

  it("keeps the direct detach fence after an attachment probe throws", async () => {
    const { session, webContents } = createHarness();
    webContents.debugger.attach("1.3");
    const lease = session.acquire();
    await lease.ready();
    const unlisten = session.onBindingCalled(() => undefined);
    const browserDebugger = webContents.debugger;
    vi.spyOn(browserDebugger, "isAttached").mockImplementationOnce(() => {
      throw new Error("transient attachment probe failure");
    });

    const stop = session.stopFieldReader(49, "globalThis.reader.stop()");
    unlisten();
    lease.release();
    browserDebugger.emitDetach("external detach");
    await stop;

    expect(browserDebugger.commands).not.toContainEqual(
      expect.objectContaining({
        method: "Runtime.evaluate",
        params: expect.objectContaining({ contextId: 49 }),
      }),
    );
    session.dispose();
  });

  it("does not let a failed pending touch disable overwrite a newer lease request", async () => {
    const { session, webContents } = createHarness();
    webContents.debugger.attach("1.3");
    const firstLease = session.acquireBare();
    await firstLease.ready();
    await session.setTouchEmulation(true);
    webContents.debugger.deferResponse(
      "Emulation.setTouchEmulationEnabled",
      undefined,
    );
    const disabling = session.setTouchEmulation(false);
    await webContents.debugger.until(() =>
      webContents.debugger.commands.some(
        (command) =>
          command.method === "Emulation.setTouchEmulationEnabled" &&
          command.params.enabled === false,
      ),
    );

    firstLease.release();
    await expect(disabling).rejects.toThrow(
      "Browser debugger detached during command",
    );
    const newerLease = session.acquireBare();
    await newerLease.ready();
    await session.setTouchEmulation(true);
    webContents.debugger.rejectResponse(
      "Emulation.setTouchEmulationEnabled",
      undefined,
      new Error("stale disable failed"),
    );
    const touchCommands = webContents.debugger.commands.filter(
      (command) => command.method === "Emulation.setTouchEmulationEnabled",
    );
    const cleanupDisableIndex = touchCommands.findLastIndex(
      (command) => command.params.enabled === false,
    );
    const newerEnableIndex = touchCommands.findLastIndex(
      (command) => command.params.enabled === true,
    );
    expect(cleanupDisableIndex).toBeGreaterThanOrEqual(0);
    expect(newerEnableIndex).toBeGreaterThan(cleanupDisableIndex);
    expect(
      touchCommands.filter((command) => command.params.enabled === false),
    ).toHaveLength(2);

    expect(
      webContents.debugger.commands
        .filter(
          (command) => command.method === "Emulation.setTouchEmulationEnabled",
        )
        .at(-1),
    ).toEqual(
      expect.objectContaining({ params: { enabled: true, maxTouchPoints: 5 } }),
    );
    newerLease.release();
    session.dispose();
  });

  it("contains a pending touch-disable failure when its lease is disposed", async () => {
    const { session, webContents } = createHarness();
    webContents.debugger.attach("1.3");
    const lease = session.acquireBare();
    await lease.ready();
    await session.setTouchEmulation(true);
    webContents.debugger.deferResponse(
      "Emulation.setTouchEmulationEnabled",
      undefined,
    );
    const disabling = session.setTouchEmulation(false);
    await webContents.debugger.until(() =>
      webContents.debugger.commands.some(
        (command) =>
          command.method === "Emulation.setTouchEmulationEnabled" &&
          command.params.enabled === false,
      ),
    );

    expect(() => session.dispose()).not.toThrow();
    expect(
      webContents.debugger.commands.filter(
        (command) =>
          command.method === "Emulation.setTouchEmulationEnabled" &&
          command.params.enabled === false,
      ),
    ).toHaveLength(2);
    webContents.debugger.rejectResponse(
      "Emulation.setTouchEmulationEnabled",
      undefined,
      new Error("disable failed during disposal"),
    );
    await expect(disabling).rejects.toThrow("disable failed during disposal");
    lease.release();
  });

  it.each(["release", "dispose"] as const)(
    "contains a synchronous touch cleanup send failure during %s",
    async (cleanup) => {
      const { session, webContents } = createHarness();
      webContents.debugger.attach("1.3");
      const lease = session.acquireBare();
      await lease.ready();
      await session.setTouchEmulation(true);
      const sendCommand = vi
        .spyOn(webContents.debugger, "sendCommand")
        .mockImplementationOnce(() => {
          throw new Error("synchronous cleanup send failure");
        });

      expect(() => {
        if (cleanup === "release") lease.release();
        else session.dispose();
      }).not.toThrow();
      expect(sendCommand).toHaveBeenCalledWith(
        "Emulation.setTouchEmulationEnabled",
        { enabled: false },
        undefined,
      );
      if (cleanup === "release") session.dispose();
      else lease.release();
    },
  );

  it.each(["full", "bare"] as const)(
    "applies touch emulation with a %s lease, replays it after renewal, and clears it on release",
    async (kind) => {
      const { session, webContents } = createHarness();
      const lease = kind === "full" ? session.acquire() : session.acquireBare();
      await lease.ready();

      await session.setTouchEmulation(true);
      expect(webContents.debugger.commands).toContainEqual(
        expect.objectContaining({
          method: "Emulation.setTouchEmulationEnabled",
          params: { enabled: true, maxTouchPoints: 5 },
        }),
      );

      const beforeRenewal = webContents.debugger.commands.length;
      session.renewAttachment();
      await lease.ready();
      expect(
        webContents.debugger.commands
          .slice(beforeRenewal)
          .filter(
            (command) =>
              command.method === "Emulation.setTouchEmulationEnabled",
          ),
      ).toContainEqual(
        expect.objectContaining({
          params: { enabled: true, maxTouchPoints: 5 },
        }),
      );

      lease.release();
      expect(webContents.debugger.commands).toContainEqual(
        expect.objectContaining({
          method: "Emulation.setTouchEmulationEnabled",
          params: { enabled: false },
        }),
      );
    },
  );

  it("reattaches and holds a full lease ready until domains are enabled", async () => {
    const { session, webContents } = createHarness();
    const lease = session.acquire();
    await lease.ready();
    const commandCount = webContents.debugger.commands.length;
    webContents.debugger.deferResponse("Page.enable", undefined);

    session.renewAttachment();

    expect(webContents.debugger.isAttached()).toBe(true);
    const ready = lease.ready();
    const nextCommand = ready.then(() =>
      session.sendCommand(
        "Input.dispatchMouseEvent",
        { type: "mousePressed" },
        undefined,
      ),
    );
    await webContents.debugger.until(() =>
      webContents.debugger.commands
        .slice(commandCount)
        .some((command) => command.method === "Page.enable"),
    );
    expect(
      webContents.debugger.commands
        .slice(commandCount)
        .map((command) => command.method),
    ).toContain("Page.enable");
    expect(
      webContents.debugger.commands.some(
        (command) => command.method === "Input.dispatchMouseEvent",
      ),
    ).toBe(false);

    webContents.debugger.resolveResponse("Page.enable", undefined, {});
    await ready;
    await nextCommand;

    const methods = webContents.debugger.commands
      .slice(commandCount)
      .map((command) => command.method);
    expect(methods.indexOf("Page.enable")).toBeLessThan(
      methods.indexOf("Input.dispatchMouseEvent"),
    );
    lease.release();
  });

  it("makes a concurrent bare ready wait for an in-flight touch replay", async () => {
    const { session, webContents } = createHarness();
    const lease = session.acquireBare();
    await lease.ready();
    await session.setTouchEmulation(true);

    const commandsBeforeRenewal = webContents.debugger.commands.length;
    webContents.debugger.deferResponse(
      "Emulation.setTouchEmulationEnabled",
      undefined,
    );
    session.renewAttachment();
    await webContents.debugger.until(() =>
      webContents.debugger.commands
        .slice(commandsBeforeRenewal)
        .some(
          (command) =>
            command.method === "Emulation.setTouchEmulationEnabled" &&
            command.params.enabled === true,
        ),
    );

    const concurrentLease = session.acquireBare();
    let replayResolved = false;
    let readyResolvedBeforeReplay = false;
    const concurrentReady = concurrentLease.ready().then(() => {
      if (!replayResolved) readyResolvedBeforeReplay = true;
    });
    await webContents.debugger.sendCommand("Page.getFrameTree", {}, undefined);
    expect(readyResolvedBeforeReplay).toBe(false);

    replayResolved = true;
    webContents.debugger.resolveResponse(
      "Emulation.setTouchEmulationEnabled",
      undefined,
      {},
    );
    await concurrentReady;
    concurrentLease.release();
    lease.release();
  });

  it("retries a failed touch replay on a later bare ready on the same attachment", async () => {
    const { session, webContents } = createHarness();
    const lease = session.acquireBare();
    await lease.ready();
    await session.setTouchEmulation(true);
    webContents.debugger.detach();
    webContents.debugger.failures.set(
      "Emulation.setTouchEmulationEnabled",
      new Error("touch replay failed"),
    );

    await expect(lease.ready()).rejects.toThrow("touch replay failed");
    expect(webContents.debugger.isAttached()).toBe(true);
    const attachmentGeneration = webContents.debugger.attachmentGeneration;
    const commandsBeforeRetry = webContents.debugger.commands.length;
    webContents.debugger.failures.delete("Emulation.setTouchEmulationEnabled");

    await lease.ready();

    expect(webContents.debugger.attachmentGeneration).toBe(
      attachmentGeneration,
    );
    expect(
      webContents.debugger.commands
        .slice(commandsBeforeRetry)
        .filter(
          (command) =>
            command.method === "Emulation.setTouchEmulationEnabled" &&
            command.params.enabled === true,
        ),
    ).toHaveLength(1);
    lease.release();
  });

  it("sends an abandoned input before the renewal detaches and reattaches, and delivers nothing for its late answer", async () => {
    const { session, webContents } = createHarness();
    const lease = session.acquire();
    await lease.ready();
    type Delivery =
      | {
          readonly kind: "input";
          readonly inputType: string;
          readonly attachmentGeneration: number;
        }
      | {
          readonly kind: "attach" | "detach";
          readonly attachmentGeneration: number;
        };
    const deliveries: Delivery[] = [];
    const abandonedAttachment = webContents.debugger.attachmentGeneration;
    webContents.debugger.on("detach", () => {
      deliveries.push({
        kind: "detach",
        attachmentGeneration: webContents.debugger.attachmentGeneration,
      });
    });
    webContents.debugger.onAttach = () => {
      deliveries.push({
        kind: "attach",
        attachmentGeneration: webContents.debugger.attachmentGeneration,
      });
    };
    webContents.debugger.onSendCommand = (command) => {
      if (command.method !== "Input.dispatchMouseEvent") return;
      const inputType = command.params.type;
      if (typeof inputType !== "string") return;
      deliveries.push({
        kind: "input",
        inputType,
        attachmentGeneration: webContents.debugger.attachmentGeneration,
      });
    };
    webContents.debugger.deferResponse("Input.dispatchMouseEvent", undefined);
    const abandonedWheel = session.sendCommand(
      "Input.dispatchMouseEvent",
      { type: "mouseWheel", deltaX: 0, deltaY: 40 },
      undefined,
    );
    void abandonedWheel.catch(() => undefined);

    session.renewAttachment();
    await lease.ready();
    await session.sendCommand(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", button: "left" },
      undefined,
    );
    expect(deliveries).toEqual([
      {
        kind: "input",
        inputType: "mouseWheel",
        attachmentGeneration: abandonedAttachment,
      },
      {
        kind: "detach",
        attachmentGeneration: abandonedAttachment + 1,
      },
      {
        kind: "attach",
        attachmentGeneration: abandonedAttachment + 2,
      },
      {
        kind: "input",
        inputType: "mousePressed",
        attachmentGeneration: abandonedAttachment + 2,
      },
    ]);

    // The renewal alone ends the abandoned command; no answer has arrived.
    await expect(abandonedWheel).rejects.toThrow(
      "Browser debugger detached during command",
    );
    const deliveriesBeforeLateAnswer = [...deliveries];
    webContents.debugger.resolveResponse(
      "Input.dispatchMouseEvent",
      undefined,
      {},
    );
    // Anything the late answer set off is queued ahead of this round trip.
    await session.sendCommand("Page.getFrameTree", {}, undefined);
    expect(deliveries).toEqual(deliveriesBeforeLateAnswer);
    lease.release();
  });

  it("does not renew a debugger attached by another owner", async () => {
    const { session, webContents } = createHarness();
    webContents.debugger.attach("1.3");
    const lease = session.acquireBare();
    await lease.ready();
    let renewed = 0;
    session.onRenewed(() => {
      renewed += 1;
    });
    const generation = webContents.debugger.attachmentGeneration;

    session.renewAttachment();

    expect(webContents.debugger.isAttached()).toBe(true);
    expect(webContents.debugger.attachmentGeneration).toBe(generation);
    expect(renewed).toBe(0);
    lease.release();
  });

  it("does not renew when the debugger is not attached", () => {
    const { session, webContents } = createHarness();
    let detachEvents = 0;
    let renewed = 0;
    webContents.debugger.on("detach", () => {
      detachEvents += 1;
    });
    session.onRenewed(() => {
      renewed += 1;
    });

    session.renewAttachment();

    expect(webContents.debugger.isAttached()).toBe(false);
    expect(detachEvents).toBe(0);
    expect(renewed).toBe(0);
  });

  it("does not renew after disposal or notify cleared listeners", async () => {
    const { session, webContents } = createHarness();
    const lease = session.acquire();
    await lease.ready();
    let detachEvents = 0;
    let renewed = 0;
    webContents.debugger.on("detach", () => {
      detachEvents += 1;
    });
    session.onRenewed(() => {
      renewed += 1;
    });

    session.dispose();
    const generation = webContents.debugger.attachmentGeneration;
    session.renewAttachment();

    expect(webContents.debugger.attachmentGeneration).toBe(generation);
    expect(detachEvents).toBe(1);
    expect(renewed).toBe(0);
    lease.release();
  });

  it("marks its detach as a renewal only while the detach event fires", async () => {
    const { session, webContents } = createHarness();
    const lease = session.acquireBare();
    await lease.ready();
    const renewingDuringDetach: boolean[] = [];
    webContents.debugger.on("detach", () => {
      renewingDuringDetach.push(session.isRenewing());
    });

    session.renewAttachment();

    expect(renewingDuringDetach).toEqual([true]);
    expect(session.isRenewing()).toBe(false);
    lease.release();
  });

  it("reports one detach reason for a renewal", async () => {
    const { session, detachReports } = createHarness();
    const lease = session.acquireBare();
    await lease.ready();

    session.renewAttachment();

    expect(detachReports).toEqual(["Debugger renewed after an input fault"]);
    lease.release();
  });
});
