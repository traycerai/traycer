import type { SimulatorCatalogRecord } from "@traycer/protocol/host/simulator/catalog-contracts";
import { describe, expect, it } from "vitest";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { SimulatorPendingOpen } from "@/stores/epics/simulator-pending-opens-store";
import { simulatorGroups } from "../rows";

function record(
  sessionId: string,
  patch: Partial<SimulatorCatalogRecord>,
): SimulatorCatalogRecord {
  return {
    epicId: "task-1",
    hostId: "host-a",
    sessionId,
    inventoryRevision: 1,
    lastActivityAt: 100,
    instanceKey: "udid-1",
    simulatorId: "udid-1",
    name: "iPhone 16",
    platform: "ios",
    version: "18.0",
    cloneOf: null,
    drivenByAgent: false,
    idleUntil: null,
    endedReason: null,
    ...patch,
  };
}

function pending(
  requestId: string,
  patch: Partial<SimulatorPendingOpen>,
): SimulatorPendingOpen {
  return {
    requestId,
    epicId: "task-1",
    hostId: "host-a",
    simulatorId: "udid-1",
    instanceKey: null,
    name: "iPhone 16",
    platform: "ios",
    version: "18.0",
    sessionId: null,
    seenOpening: false,
    answerLost: false,
    placed: false,
    ...patch,
  };
}

function host(
  hostId: string,
  name: string,
  state: HostScopeOption["health"]["state"],
): HostScopeOption {
  return {
    hostId,
    name,
    isLocalMachine: false,
    isActive: false,
    connectable: true,
    settingUp: false,
    terminalRunNote: null,
    registered: true,
    platform: null,
    version: null,
    health: { state, label: state, detail: null, tone: "idle" },
    updateState: null,
    entry: null,
    item: null,
    kind: null,
    sandbox: null,
  };
}

describe("simulatorGroups", () => {
  it("gives one live row and one closed row for a live and an ended session on one copy", () => {
    const [group] = simulatorGroups({
      records: [
        record("ended", { endedReason: "archived" }),
        record("live", { lastActivityAt: 200 }),
      ],
      pending: [],
      hosts: [],
    });
    expect(group.data).toMatchObject([
      { kind: "live", records: [{ sessionId: "live" }] },
      {
        kind: "ended",
        reason: "archived",
        records: [{ sessionId: "ended" }],
      },
    ]);
    expect(new Set(group.data.map((row) => row.key)).size).toBe(2);
  });

  it("folds the person's and the agent's sessions on one copy into one row", () => {
    const [group] = simulatorGroups({
      records: [
        record("agent", { drivenByAgent: true, idleUntil: 9_000 }),
        record("person", { lastActivityAt: 300 }),
      ],
      pending: [],
      hosts: [],
    });
    expect(group.data).toMatchObject([
      {
        kind: "live",
        drivenByAgent: true,
        idleUntil: 9_000,
        records: [{ sessionId: "person" }, { sessionId: "agent" }],
      },
    ]);
  });

  it("groups one copy key apart on each computer, by name, without removed ones", () => {
    const groups = simulatorGroups({
      records: [
        record("a", {}),
        record("b", { hostId: "host-b" }),
        record("c", { hostId: "host-c" }),
      ],
      pending: [],
      hosts: [
        host("host-a", "Studio", "online"),
        host("host-b", "Mini", "offline"),
        host("host-c", "Old", "removed"),
      ],
    });
    expect(groups).toMatchObject([
      { hostId: "host-b", name: "Mini", offline: true },
      { hostId: "host-a", name: "Studio", offline: false },
    ]);
    expect(groups.map((group) => group.data.length)).toEqual([1, 1]);
  });

  it("shows one row for a Boot pressed twice, and Opening apart from Booting", () => {
    const [group] = simulatorGroups({
      records: [],
      pending: [
        pending("first", {}),
        pending("second", {}),
        pending("watch", { instanceKey: "udid-1" }),
      ],
      hosts: [],
    });
    expect(group.data).toMatchObject([
      { kind: "pending", requestId: "first", attaching: false },
      { kind: "pending", requestId: "watch", attaching: true },
    ]);
  });

  it("drops a pending row the catalog already covers", () => {
    const [group] = simulatorGroups({
      records: [record("held", {})],
      pending: [
        pending("answered", { sessionId: "held" }),
        pending("watch", { instanceKey: "udid-1" }),
      ],
      hosts: [],
    });
    expect(group.data.map((row) => row.kind)).toEqual(["live"]);
  });
});
