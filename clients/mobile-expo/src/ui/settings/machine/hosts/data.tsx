import { useState } from "react";
import { ActivityIndicator } from "react-native";
import {
  useMigrationRun,
  useMigrationRunStore,
} from "@/stores/migration/migration-run-store";
import {
  sessionImportDoneCount,
  sessionImportIsRunning,
  useSessionImportRun,
} from "@/stores/session-import/session-import-run-store";
import { useAppearance } from "../../../appearance";
import {
  openSessionImport,
  useCanImport,
} from "../../../create/session-import/ImportScreen";
import { useNavigator } from "../../../shell/navigator";
import { toast } from "../../../shell/toast";
import {
  confirmDestructive,
  Group,
  Note,
  Page,
  Row,
  rpc,
  useReading,
  type Remote,
} from "../../controls";
import { useCell } from "../cell";
import { sayFailed } from "./failed";
import { liveOf } from "./live";
import { migrationLine, startMigration } from "./migration";
import { useHost, type HostState } from "./state";

/** What a computer keeps on its own disk, and moving it to the cloud. */
export function DataPage({ hostId, name }: { hostId: string; name: string }) {
  const host = useHost(hostId, name);
  return (
    <Page refresh={host.refresh}>
      {host.remote !== null ? (
        <>
          <Migration host={host} remote={host.remote} />
          <Snapshots host={host} remote={host.remote} />
        </>
      ) : (
        <Note>
          {host.phase === "connecting"
            ? `Connecting to ${host.name}…`
            : `These live on ${host.name}'s disk, so they need a connection to it.`}
        </Note>
      )}
    </Page>
  );
}

function Migration({ host, remote }: { host: HostState; remote: Remote }) {
  const run = useMigrationRun(host.hostId);
  const elsewhere = useMigrationRunStore((state) => state.remoteRunning);
  const running = run.status === "running" || elsewhere;
  return (
    <Group title="Data & migration" footer={migrationLine(run)}>
      <ImportRow host={host} />
      <Row
        label="Re-attempt migration"
        symbol="icloud.and.arrow.up"
        chevron={false}
        busy={running}
        disabled={!host.canEdit}
        onPress={() => startMigration(remote, () => void host.refresh())}
      />
    </Group>
  );
}

/** The import screen follows a run already going on this computer. */
function ImportRow({ host }: { host: HostState }) {
  const { computer, remote, hostId, canEdit } = host;
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const available = useCanImport(remote);
  const run = useSessionImportRun(hostId);
  const status = useReading(
    hostId,
    remote !== null && available && host.supports("sessionImport.status")
      ? () => rpc(remote, "sessionImport.status", {})
      : null,
  );
  if (!available || computer === null) return null;
  const active = sessionImportIsRunning(run)
    ? { done: sessionImportDoneCount(run), total: run.total }
    : (status.data?.active ?? null);
  return (
    <Row
      label="Import your work"
      detail={
        active === null
          ? "Bring work you already started in Claude Code, Codex, Antigravity, or OpenCode into Traycer as tasks."
          : active.total === 0
            ? "Starting import…"
            : `Importing ${active.done} of ${active.total}…`
      }
      symbol="square.and.arrow.down"
      disabled={!canEdit}
      onPress={() => openSessionImport(navigator, computer)}
    >
      {active !== null && <ActivityIndicator color={colors.muted} />}
    </Row>
  );
}

function sizeOf(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** exponent;
  const precision =
    exponent === 0 || value >= 10 || Number.isInteger(value) ? 0 : 1;
  return `${value.toFixed(precision)} ${units[exponent] ?? "TB"}`;
}

function Snapshots({ host, remote }: { host: HostState; remote: Remote }) {
  const { name, canEdit } = host;
  const { snapshots } = liveOf(remote);
  const size = useCell(snapshots);
  const [clearing, setClearing] = useState(false);
  const clear = async () => {
    setClearing(true);
    try {
      const { clearedBytes } = await rpc(
        remote,
        "snapshots.clearLocalSnapshots",
        {},
      );
      await snapshots.reread();
      toast({
        message: `Cleared file edit snapshots. ${sizeOf(clearedBytes)} removed.`,
        tone: "success",
      });
    } catch (error) {
      sayFailed(error, "Couldn't clear file edit snapshots.");
    } finally {
      setClearing(false);
    }
  };
  return (
    <Group
      title="File edit snapshots"
      footer={`Pre-edit file snapshots for Undo, and cached long plan content, stored on ${name}. This data stays on that host and is never synced.`}
    >
      <Row
        label="Size"
        value={
          size.data !== null
            ? sizeOf(size.data.bytes)
            : size.failed
              ? "Unavailable"
              : "Calculating"
        }
      />
      <Row
        label="Clear snapshots…"
        destructive
        busy={clearing}
        disabled={!canEdit}
        onPress={() =>
          confirmDestructive({
            title: `Clear file edit snapshots on ${name}?`,
            message: `Cleared snapshots on ${name} cannot be restored. Conversation history and checkpoint records stay visible.`,
            action: "Clear snapshots",
            onConfirm: () => void clear(),
          })
        }
      />
    </Group>
  );
}
