import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { withEnvironmentArmTerminals } from "@/lib/terminals/compose-epic-terminal-list";
import {
  plainTerminalCollectionValues,
  type PlainTerminalCapability,
  type PlainTerminalCollection,
} from "@/lib/terminals/plain-terminal-authority";
import type {
  ListedTerminalSidebarSession,
  TerminalSidebarSessionRow,
} from "@/lib/terminals/reconcile-terminal-sidebar-sessions";
import { isVisibleRawTerminalSession } from "@/lib/terminals/terminal-session-filters";

function kept({ record, runtime }: PlainTerminalProjection) {
  const running = runtime.status === "running" ? runtime : null;
  return withEnvironmentArmTerminals([], [record]).map((row) => ({
    ...row,
    session: {
      ...row.session,
      cwd: running?.currentCwd ?? row.session.cwd,
      activeProcessName: running?.activeProcessName ?? null,
    },
    runtimeStatus: runtime.status,
  }));
}

/**
 * The start page's terminals on one computer: what
 * `reconcileTerminalSidebarSessions` is for a task's.
 */
export function independentRows({
  hostId,
  capability,
  listed,
  collection,
}: {
  hostId: string;
  capability: PlainTerminalCapability["status"];
  listed: readonly ListedTerminalSidebarSession[];
  collection: PlainTerminalCollection | undefined;
}): TerminalSidebarSessionRow[] {
  if (capability === "unknown") return [];
  const durable =
    capability === "capable"
      ? plainTerminalCollectionValues(collection)
          .filter(({ record }) => record.scope.kind === "independent")
          .flatMap(kept)
      : [];
  const known = new Set(durable.map((row) => row.session.sessionId));
  const others = listed.filter(
    (session) =>
      session.scope.kind === "independent" &&
      isVisibleRawTerminalSession(session) &&
      !known.has(session.sessionId) &&
      // Everything else a durable computer lists is a shadow of the rows above.
      (capability === "legacy" || session.lifecycleOwner === "manager"),
  );
  return [
    ...others.map((session) => ({
      session,
      hostId,
      durable: false,
      runtimeStatus: "running" as const,
    })),
    ...durable,
  ];
}
