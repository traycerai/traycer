import type { SimulatorCatalogRecord } from "@traycer/protocol/host/simulator/catalog-contracts";
import {
  noteClosedSimulatorCatalogSession,
  withoutClosedSimulatorCatalogSessions,
} from "@/hooks/simulator/simulator-catalog-closed-sessions";
import type { ComputerClient } from "../../../client";
import {
  call,
  callFrom,
  type Answer,
  type Remote,
} from "../../../live/directory/rpc";
import { taskCatalogs, type Listing } from "../task-catalog";
import { holdOwner, KEPT_MS } from "../connection";
import { reread, serves, V11 } from "./calls";

/** `not-ready` is a cloud whose simulator catalog is not enabled yet. */
type Scope = Exclude<
  Answer<"simulator.catalog.read">["kind"] | "cloud",
  "available" | "unavailable"
>;

/** The simulators a task has open on every computer. */
export const simulatorCatalog = taskCatalogs<SimulatorCatalogRecord, Scope>({
  catalog: "simulator",
  async read(remote, taskId, signal) {
    if (serves(remote, "simulator.catalog.read") === false)
      return { scope: "local-only", records: [] };
    const answer = await call(
      remote,
      "simulator.catalog.read",
      { epicId: taskId },
      signal,
    );
    switch (answer.kind) {
      case "available":
        return { scope: "cloud", records: answer.snapshot.records };
      case "local-only":
      case "inaccessible":
      case "not-ready":
        return { scope: answer.kind, records: [] };
      case "unavailable":
        return null;
    }
  },
  withoutClosed: (remote, taskId, records) =>
    withoutClosedSimulatorCatalogSessions(remote.userId, taskId, records),
});

/** Whether a session opened now ever gets a row of its own. */
export const listsSessions = ({
  scope,
}: Listing<SimulatorCatalogRecord, Scope>) =>
  scope === null || scope === "cloud";

/**
 * Ends every session in a row, or retires the one a closed row tells of. Each
 * session its computer ended is gone from the list even when another refused.
 */
export async function closeSessions({
  computer,
  reader,
  taskId,
  hostId,
  records,
}: {
  computer: ComputerClient;
  /** Whose catalog the row came from. */
  reader: Remote;
  taskId: string;
  hostId: string;
  records: readonly SimulatorCatalogRecord[];
}): Promise<void> {
  const { remote: owner, release } = await holdOwner(computer, hostId, KEPT_MS);
  const settled = await Promise.allSettled(
    records.map(async (record) => {
      await callFrom(
        owner,
        "simulator.close",
        V11,
        {
          epicId: taskId,
          simulatorId: record.simulatorId,
          shutdown: false,
          sessionId: record.sessionId,
        },
        null,
      );
      noteClosedSimulatorCatalogSession(reader.userId, record);
    }),
  );
  const catalog = simulatorCatalog(reader, taskId);
  catalog.settle();
  catalog.refresh();
  reread(owner);
  release();
  for (const result of settled)
    if (result.status === "rejected") throw result.reason;
}
