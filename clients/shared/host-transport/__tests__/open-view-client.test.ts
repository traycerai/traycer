import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  OpenViewConfirmation,
  OpenViewRequest,
} from "@traycer/protocol/host/open-view";
import { FakeStreamClient } from "../__testing__/fake-stream-client";
import { OpenViewClient, type OpenViewEvent } from "../open-view-client";

function request(): OpenViewRequest {
  return {
    epicId: "epic-1",
    environmentId: null,
    hostId: "host-1",
    home: { kind: "local", hostId: "host-1", generation: 4 },
    windowId: "window-1",
    paneId: "pane-1",
    generation: 2,
    resource: {
      kind: "file",
      workspaceId: "workspace-1",
      path: "src/main.ts",
      revision: "rev-7",
      target: null,
    },
    preview: null,
  };
}

afterEach(() => vi.useRealTimers());

describe("OpenViewClient", () => {
  function admitted() {
    vi.useFakeTimers();
    const transport = new FakeStreamClient(true);
    const events: OpenViewEvent[] = [];
    const closed: string[] = [];
    const opening = new OpenViewClient({
      client: transport,
      request: request(),
      onEvent: (event) => events.push(event),
      onClose: (reason) => closed.push(reason),
    });
    const session = transport.sessions[0];
    expect(session).toBeDefined();
    if (!session) throw new Error("openView stream did not open");
    session.negotiatedSchemaVersion = { major: 1, minor: 0 };
    expect(transport.subscribesAtVersion[0]).toMatchObject({
      method: "epic.openView",
      schemaVersion: { major: 1, minor: 0 },
      params: request(),
    });

    session.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding: { attemptId: "attempt-a", viewId: "view-a" },
        subscriberId: "subscriber-a",
        readId: null,
        preview: null,
      },
      null,
    );
    session.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding: { attemptId: "attempt-a", viewId: "view-a" },
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: { kind: "local", hostId: "host-1", generation: 4 },
        environmentId: null,
      },
      null,
    );
    expect(session.framesOfKind("admitted")).toEqual([
      {
        kind: "admitted",
        hasBinaryPayload: false,
        binding: { attemptId: "attempt-a", viewId: "view-a" },
        sequence: 0,
      },
    ]);
    expect(opening.permits()).toBe(true);
    expect(opening.canAct()).toBe(false);

    const confirmation: OpenViewConfirmation = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      binding: { attemptId: "attempt-a", viewId: "view-a" },
      subscriberId: "subscriber-a",
      cut: { revision: "rev-7", anchor: "line-4", window: 0, empty: false },
      confirmationId: "confirmation-a",
      readId: null,
    };
    const resync = {
      kind: "resync",
      hasBinaryPayload: false,
      binding: confirmation.binding,
      confirmationId: confirmation.confirmationId,
    };
    return { opening, session, events, closed, confirmation, resync };
  }

  it.each(["receipt", "material"] as const)(
    "answers a %s resync that overtakes the ordinary confirmation",
    (requested) => {
      const { opening, session, events, confirmation, resync } = admitted();
      session.emit(
        requested === "receipt"
          ? resync
          : {
              kind: "resync",
              hasBinaryPayload: false,
              binding: confirmation.binding,
            },
        null,
      );
      expect(events.at(-1)?.kind).toBe(
        requested === "receipt" ? "granted" : "resync",
      );
      opening.confirm({
        ...confirmation,
        binding: { attemptId: "attempt-b", viewId: "view-b" },
      });
      expect(events.some((event) => event.kind === "confirmed")).toBe(false);
      expect(session.framesOfKind("received")).toHaveLength(0);
      opening.confirm(confirmation);
      expect(session.framesOfKind("received")).toEqual([
        {
          kind: "received",
          hasBinaryPayload: false,
          binding: confirmation.binding,
          confirmation,
        },
      ]);
      expect(opening.hasPainted()).toBe(false);
      opening.close();
    },
  );

  it("acknowledges delivery separately from paint and waits for ready before actions", () => {
    const { opening, session, events, closed, confirmation, resync } =
      admitted();
    opening.confirm(confirmation);
    expect(events.at(-1)).toMatchObject({ kind: "confirmed", confirmation });
    expect(opening.canAct()).toBe(false);

    const confirmedEvent = events.at(-1);
    if (!confirmedEvent || confirmedEvent.kind !== "confirmed")
      throw new Error("matching confirmation was not accepted");
    session.emit({ ...resync, confirmationId: "foreign-confirmation" }, null);
    expect(session.framesOfKind("received")).toHaveLength(0);
    session.emit(resync, null);
    expect(session.framesOfKind("received")).toEqual([
      {
        kind: "received",
        hasBinaryPayload: false,
        binding: confirmation.binding,
        confirmation,
      },
    ]);
    expect(opening.hasPainted()).toBe(false);
    expect(opening.isReady()).toBe(false);
    expect(session.framesOfKind("painted")).toHaveLength(0);
    opening.painted(confirmedEvent.confirmation);
    expect(opening.canAct()).toBe(false);
    session.emit({ ...resync, confirmationId: "foreign-confirmation" }, null);
    expect(session.framesOfKind("painted")).toHaveLength(1);
    session.emit(resync, null);
    expect(session.framesOfKind("painted")).toHaveLength(2);
    expect(session.framesOfKind("painted")[0]).toEqual(
      session.framesOfKind("painted")[1],
    );
    expect(events.at(-1)).toBe(confirmedEvent);
    session.emit(
      {
        kind: "ready",
        hasBinaryPayload: false,
        binding: confirmation.binding,
        confirmationId: confirmation.confirmationId,
        canWrite: true,
      },
      null,
    );
    expect(opening.canAct()).toBe(true);
    session.emit(resync, null);
    expect(session.framesOfKind("painted")).toHaveLength(2);
    expect(session.framesOfKind("received")).toHaveLength(1);
    expect(closed).toEqual([]);
    opening.close();
  });

  it("invalidates a retained confirmation when navigation advances the window", () => {
    const { opening, confirmation } = admitted();
    opening.confirm(confirmation);
    expect(opening.hasCurrentConfirmation(confirmation.cut)).toBe(true);
    const priorWindow = opening.openingWindow;
    opening.anchor("line-5");
    expect(opening.openingWindow).toBe(priorWindow + 1);
    expect(opening.hasCurrentConfirmation(confirmation.cut)).toBe(false);
  });

  it("carries an untargeted material resync across repeated moves and receives only the current window", () => {
    const { opening, session, events, confirmation } = admitted();
    session.emit(
      {
        kind: "resync",
        hasBinaryPayload: false,
        binding: confirmation.binding,
      },
      null,
    );

    opening.anchor("line-5");
    opening.page("cursor-next");
    opening.anchor("line-6");
    expect(session.framesOfKind("anchor").map((frame) => frame.window)).toEqual(
      [1, 3],
    );
    expect(session.framesOfKind("page").map((frame) => frame.window)).toEqual([
      2,
    ]);

    const confirmationB1 = {
      ...confirmation,
      confirmationId: "confirmation-b1",
      cut: { ...confirmation.cut, anchor: "line-5", window: 1 },
    };
    const confirmationB2 = {
      ...confirmation,
      confirmationId: "confirmation-b2",
      cut: { ...confirmation.cut, anchor: "line-5", window: 2 },
    };
    const confirmationB3 = {
      ...confirmation,
      confirmationId: "confirmation-b3",
      cut: { ...confirmation.cut, anchor: "line-6", window: 3 },
    };
    opening.confirm(confirmation);
    opening.confirm(confirmationB1);
    opening.confirm(confirmationB2);
    expect(session.framesOfKind("received")).toHaveLength(0);

    opening.confirm(confirmationB3);
    opening.confirm(confirmationB3);
    expect(session.framesOfKind("received")).toEqual([
      {
        kind: "received",
        hasBinaryPayload: false,
        binding: confirmation.binding,
        confirmation: confirmationB3,
      },
    ]);
    expect(events.filter((event) => event.kind === "confirmed")).toEqual([
      {
        kind: "confirmed",
        hasBinaryPayload: false,
        binding: confirmation.binding,
        confirmation: confirmationB3,
      },
    ]);
    expect(session.framesOfKind("painted")).toHaveLength(0);
    expect(events.some((event) => event.kind === "ready")).toBe(false);
    expect(opening.hasPainted()).toBe(false);
    expect(opening.canAct()).toBe(false);
    opening.close();
  });

  it("clears a pending named A resync on movement instead of answering it with B", () => {
    const { opening, session, events, confirmation, resync } = admitted();
    session.emit(resync, null);
    opening.anchor("line-5");
    opening.page("cursor-next");
    opening.anchor("line-6");

    const confirmationB = {
      ...confirmation,
      confirmationId: "confirmation-b",
      cut: { ...confirmation.cut, anchor: "line-6", window: 3 },
    };
    opening.confirm(confirmation);
    opening.confirm(confirmationB);

    expect(session.framesOfKind("received")).toHaveLength(0);
    expect(session.framesOfKind("painted")).toHaveLength(0);
    expect(events.filter((event) => event.kind === "confirmed")).toEqual([
      {
        kind: "confirmed",
        hasBinaryPayload: false,
        binding: confirmation.binding,
        confirmation: confirmationB,
      },
    ]);
    expect(events.some((event) => event.kind === "ready")).toBe(false);
    expect(opening.hasPainted()).toBe(false);
    expect(opening.canAct()).toBe(false);
    opening.close();
  });

  it("closes when the grant binding belongs to a different reservation", () => {
    vi.useFakeTimers();
    const transport = new FakeStreamClient(true);
    const events: OpenViewEvent[] = [];
    const closed: string[] = [];
    const opening = new OpenViewClient({
      client: transport,
      request: request(),
      onEvent: (event) => events.push(event),
      onClose: (reason) => closed.push(reason),
    });
    const session = transport.sessions[0];
    if (!session) throw new Error("openView stream did not open");
    session.negotiatedSchemaVersion = { major: 1, minor: 0 };
    session.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding: { attemptId: "attempt-a", viewId: "view-a" },
        subscriberId: "subscriber-a",
        readId: null,
        preview: null,
      },
      null,
    );
    session.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding: { attemptId: "attempt-other", viewId: "view-other" },
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: { kind: "local", hostId: "host-1", generation: 4 },
        environmentId: null,
      },
      null,
    );
    expect(opening.permits()).toBe(false);
    expect(session.framesOfKind("admitted")).toHaveLength(0);
    expect(closed).toEqual(["unavailable"]);
    expect(events.map((event) => event.kind)).toEqual(["reserved"]);
  });
});
