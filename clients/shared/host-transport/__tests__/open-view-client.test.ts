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
  it("admits the matching reservation and only becomes actionable after the ordinary stream paints it", () => {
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
    opening.confirm({
      ...confirmation,
      binding: { attemptId: "attempt-b", viewId: "view-b" },
    });
    expect(events.some((event) => event.kind === "confirmed")).toBe(false);
    opening.confirm(confirmation);
    expect(events.at(-1)).toMatchObject({ kind: "confirmed", confirmation });
    expect(opening.canAct()).toBe(false);

    const confirmedEvent = events.at(-1);
    if (!confirmedEvent || confirmedEvent.kind !== "confirmed")
      throw new Error("matching confirmation was not accepted");
    const resync = {
      kind: "resync",
      hasBinaryPayload: false,
      binding: confirmation.binding,
      confirmationId: confirmation.confirmationId,
    };
    session.emit(resync, null);
    expect(session.framesOfKind("painted")).toHaveLength(0);
    opening.painted(confirmedEvent.confirmation);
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
    expect(closed).toEqual([]);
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
