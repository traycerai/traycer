import { describe, expect, it } from "vitest";
import { createHarness } from "./browser-debug-session-test-support";

describe("BrowserDebugSession attachment renewal", () => {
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
          params: { enabled: true },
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
      ).toContainEqual(expect.objectContaining({ params: { enabled: true } }));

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
