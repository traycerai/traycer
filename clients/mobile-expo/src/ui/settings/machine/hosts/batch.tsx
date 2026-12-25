import { useMemo, useState } from "react";
import { FlatList, View } from "react-native";
import { observationFromCanonicalRead } from "@/lib/host/fleet-update/canonical-status-observation";
import {
  projectFleetUpdateView,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";
import type { HostListRowItem } from "@/components/settings/hosts/hosts-page-model";
import type { AccountReads } from "../../accountReads";
import { MainButton, Note, Row, rpc, useListProps } from "../../controls";
import { useSettings } from "../../frame";
import { useCells, type CellState } from "../cell";
import type { Connections } from "../fleet";
import { useConnections, useFleet } from "../inventory";
import {
  BATCH_UPDATE_CONCURRENCY,
  describeStoreFloorRefusal,
  formatBatchUpdateHeaderSummary,
  formatTargetVersionLine,
  makeTargetResult,
  type HostBatchUpdateReceipt,
  type HostBatchUpdateTarget,
  type HostBatchUpdateTargetResult,
} from "../reference/batch-update";
import type { Batch } from "./batch-plan";
import { liveOf, type Answer } from "./live";
import { ListCard } from "./list-card";
import { hostSymbol } from "./parts";
import { writeVersionPolicy } from "./work";

function because(error: unknown, otherwise: string): string {
  return error instanceof Error ? error.message : otherwise;
}

function writeTarget(account: AccountReads, target: HostBatchUpdateTarget) {
  return writeVersionPolicy(account, target.policyRoute, target.hostId, {
    desiredVersion: target.targetVersion,
    updatePolicy: undefined,
    force: undefined,
  });
}

/** Asks a connected computer itself. Null when it did not answer. */
async function installNow(
  connections: Connections,
  target: HostBatchUpdateTarget,
): Promise<HostBatchUpdateTargetResult | "unconfirmed" | null> {
  const held = connections.getSnapshot().get(target.hostId);
  if (!target.isOnline || held?.phase !== "ready") return null;
  const version = target.targetVersion;
  const failed = (detail: string) =>
    makeTargetResult(target, version, { kind: "failed", detail });
  try {
    const answer = await rpc(held.remote, "host.update.install", {
      version,
      force: false,
      acceptStoreFormatLoss: false,
    });
    switch (answer.outcome) {
      case "accepted":
        return makeTargetResult(target, version, { kind: "updating" });
      case "already-updating":
        return makeTargetResult(target, version, { kind: "already-updating" });
      case "dispatch-indeterminate":
        return "unconfirmed";
      case "externally-managed":
        return failed("Updates are managed outside Traycer");
      case "cli-unavailable":
        return failed("Traycer CLI isn't available on this host");
      case "cli-failed":
        return failed(
          answer.storeFloor !== null
            ? describeStoreFloorRefusal(answer.storeFloor)
            : (answer.reason ?? "Updater exited before starting"),
        );
    }
  } catch {
    return null;
  }
}

async function updateOne(
  account: AccountReads,
  connections: Connections,
  target: HostBatchUpdateTarget,
): Promise<HostBatchUpdateTargetResult> {
  const version = target.targetVersion;
  if (target.kind === "sandbox") {
    try {
      await writeTarget(account, target);
      return makeTargetResult(target, version, {
        kind:
          target.sandboxBucket === "suspended" ? "queued-resume" : "updating",
      });
    } catch (error) {
      return makeTargetResult(target, version, {
        kind: "failed",
        detail: because(error, "Couldn't update sandbox policy."),
      });
    }
  }
  const direct = await installNow(connections, target);
  const result = direct === "unconfirmed" ? null : direct;
  if (result?.state.kind === "failed") return result;
  try {
    await writeTarget(account, target);
  } catch (error) {
    if (result?.state.kind === "updating") return result;
    const detail = because(error, "Couldn't update this host.");
    return makeTargetResult(target, version, {
      kind: "failed",
      detail:
        direct === "unconfirmed"
          ? `Couldn't confirm the install. ${detail}`
          : detail,
    });
  }
  return (
    result ?? makeTargetResult(target, version, { kind: "queued-checkin" })
  );
}

async function updateAll(
  account: AccountReads,
  connections: Connections,
  targets: readonly HostBatchUpdateTarget[],
): Promise<readonly HostBatchUpdateTargetResult[]> {
  const results = new Map<string, HostBatchUpdateTargetResult>();
  const waiting = [...targets];
  const work = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift())
      results.set(next.hostId, await updateOne(account, connections, next));
  };
  await Promise.all(
    Array.from(
      { length: Math.min(BATCH_UPDATE_CONCURRENCY, targets.length) },
      work,
    ),
  );
  return targets.flatMap(({ hostId }) => results.get(hostId) ?? []);
}

export function BatchUpdate({
  batch,
  onDone,
}: {
  batch: Batch;
  onDone: (receipt: HostBatchUpdateReceipt) => void;
}) {
  const { account, back } = useSettings();
  const fleet = useFleet();
  const list = useListProps();
  const [updating, setUpdating] = useState(false);
  const { targets } = batch;
  const update = async () => {
    if (account === null) return;
    setUpdating(true);
    const results = await updateAll(account, fleet.connections, targets);
    onDone({ targetVersion: batch.version, results });
    back();
    void fleet.hosts.reread();
    void fleet.sandboxes.reread();
  };
  return (
    <FlatList
      {...list}
      data={targets}
      keyExtractor={({ hostId }) => hostId}
      renderItem={({ item, index }) => (
        <ListCard first={index === 0} last={index === targets.length - 1}>
          <Row
            label={item.displayLabel}
            detail={formatTargetVersionLine(item, batch.showsTarget)}
            symbol={hostSymbol(item)}
          />
        </ListCard>
      )}
      ListFooterComponent={
        <View style={{ paddingTop: 20 }}>
          <MainButton
            label={batch.action}
            busy={updating}
            disabled={
              account === null ||
              targets.length === 0 ||
              targets.some(({ targetVersion }) => targetVersion.length === 0)
            }
            onPress={() => void update()}
          />
        </View>
      }
    />
  );
}

function viewOf(
  hostId: string,
  state: CellState<Answer<"host.status">> | undefined,
): FleetUpdateView {
  return projectFleetUpdateView({
    observation:
      state === undefined || state.data === null || state.at === null
        ? null
        : observationFromCanonicalRead({
            hostId,
            status: state.data,
            dataUpdatedAt: state.at,
            health: {
              isError: state.failed,
              fetchStatus: state.loading ? "fetching" : "idle",
              isStale: false,
              hasLiveSource: true,
            },
            source: "selected",
            legacyFacts: null,
          }),
    nowMs: state?.at ?? 0,
    connected: state !== undefined,
  });
}

/** How the last "Update N hosts" is going, from each host's own answers. */
export function BatchProgress({
  receipt,
  hosts,
}: {
  receipt: HostBatchUpdateReceipt;
  hosts: readonly HostListRowItem[];
}) {
  const connections = useConnections();
  const watched = useMemo(
    () =>
      receipt.results.flatMap(({ hostId }) => {
        const held = connections.get(hostId);
        return held?.phase === "ready"
          ? [{ hostId, cell: liveOf(held.remote).status }]
          : [];
      }),
    [receipt, connections],
  );
  const cells = useMemo(() => watched.map(({ cell }) => cell), [watched]);
  const states = useCells(cells);
  const { text, failures } = formatBatchUpdateHeaderSummary({
    receipt,
    rowsById: new Map(hosts.map((host) => [host.hostId, host])),
    updateViewForHost: (hostId) =>
      viewOf(
        hostId,
        states[watched.findIndex((entry) => entry.hostId === hostId)],
      ),
  });
  if (text.length === 0) return null;
  return (
    <Note>
      {[
        text,
        ...failures.map(({ hostName, detail }) => `${hostName}: ${detail}`),
      ].join("\n")}
    </Note>
  );
}
