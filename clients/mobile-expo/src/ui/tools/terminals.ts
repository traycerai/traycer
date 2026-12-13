import { TerminalStreamClient } from "@traycer-clients/shared/host-transport/terminal-stream-client";
import {
  hasHostStreams,
  read,
  snapshot,
  unsupported,
  type ReadContext,
} from "./read";

export interface Terminal {
  id: string;
  hostId: string;
  title: string;
  cwd: string;
  status: "running" | "dormant" | "unknown";
  grid: { cols: number; rows: number } | null;
}

function label(
  title: string | null,
  cwd: string,
  process: string | null | undefined,
  epicId: string,
  machine: string | null,
) {
  if (title?.trim()) return title.trim();
  const folder = cwd
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .at(-1);
  const home = folder === epicId;
  const name = home ? machine : folder;
  if (home && name && !process) return name;
  return [name, process?.trim() || "New Terminal"].filter(Boolean).join(" · ");
}

export async function terminals(
  ctx: ReadContext,
  machine: string,
): Promise<Terminal[]> {
  const { remote, epicId } = ctx;
  const scope = { kind: "epic", epicId } as const;
  const [listed, plain] = await Promise.all([
    read(ctx, "terminal.list", { scope }),
    read(ctx, "terminal.plain.list", { scope }).catch((error: unknown) => {
      if (unsupported(error)) return null;
      throw error;
    }),
  ]);
  const durable: Terminal[] = [];
  const owned = new Set<string>();
  for (const { record, runtime } of plain?.terminals ?? []) {
    if (record.scope.kind !== "epic" || record.scope.epicId !== epicId)
      continue;
    if (
      plain?.coverage === "partial-serving-host" &&
      record.hostId !== remote.hostId
    )
      continue;
    const local = record.hostId === remote.hostId;
    if (local) owned.add(record.terminalId);
    const running = runtime.status === "running" ? runtime : null;
    const cwd = running?.currentCwd ?? record.launch.cwd;
    durable.push({
      id: record.terminalId,
      hostId: record.hostId,
      status: runtime.status,
      title: label(
        record.manualTitle,
        cwd,
        running?.activeProcessName,
        epicId,
        local ? machine : null,
      ),
      cwd,
      grid: running ? { rows: running.rows, cols: running.cols } : null,
    });
  }
  const rows: Terminal[] = [];
  for (const session of listed.sessions) {
    if (
      session.scope.kind !== "epic" ||
      session.scope.epicId !== epicId ||
      session.sessionKind !== "terminal" ||
      session.status !== "running"
    )
      continue;
    if (
      plain !== null &&
      (session.lifecycleOwner !== "manager" || owned.has(session.sessionId))
    )
      continue;
    rows.push({
      id: session.sessionId,
      hostId: remote.hostId,
      status: "running",
      title: label(
        session.title,
        session.currentCwd,
        session.activeProcessName,
        epicId,
        machine,
      ),
      cwd: session.currentCwd,
      grid: { cols: session.cols, rows: session.rows },
    });
  }
  return rows.concat(durable);
}

// Snapshots are terminal replay data. Keep the latest printable text without
// sending escape sequences, links or clipboard controls to a native renderer.
function transcript(data: string | Uint8Array) {
  const text = typeof data === "string" ? data : new TextDecoder().decode(data);
  const escape = String.fromCharCode(27);
  const bell = String.fromCharCode(7);
  const control = new RegExp(
    escape +
      "(?:\\][^" +
      bell +
      escape +
      "]*(?:" +
      bell +
      "|" +
      escape +
      "\\\\|$)|\\[[0-?]*[ -/]*[@-~]|[()][a-zA-Z0-9]|.)",
    "g",
  );
  return text.replace(control, "").replace(/\r\n?/g, "\n").slice(-64000);
}

export async function terminalOutput(ctx: ReadContext, row: Terminal) {
  const { remote, epicId } = ctx;
  const client = remote.streamClient;
  const version = client.getMethodSchemaVersion("terminal.subscribe");
  if (
    row.hostId !== remote.hostId ||
    !row.grid ||
    row.status !== "running" ||
    !hasHostStreams(client) ||
    version?.major !== 1 ||
    version.minor < 6
  )
    throw new Error("Terminal unavailable");
  const grid = row.grid;
  return snapshot<string>(
    remote.signal,
    (accept, fail) =>
      new TerminalStreamClient({
        wsStreamClient: client,
        sessionId: row.id,
        ...grid,
        viewer: "cache",
        callbacks: {
          onSnapshot(frame, data) {
            const { session } = frame;
            if (
              frame.sessionId !== row.id ||
              session.sessionId !== row.id ||
              session.sessionKind !== "terminal" ||
              !("scope" in session) ||
              session.scope.kind !== "epic" ||
              session.scope.epicId !== epicId
            )
              return fail();
            accept(transcript(data));
          },
          onExit: fail,
          onConnectionStatus(status) {
            if (status === "closed") fail();
          },
          onData: () => {},
          onResized: () => {},
          onSessionUpdated: () => {},
          onActionAck: () => {},
        },
      }),
  );
}
