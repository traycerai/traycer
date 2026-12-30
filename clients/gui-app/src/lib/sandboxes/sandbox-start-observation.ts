import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { matchQuery } from "@tanstack/react-query";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import {
  observeConnectionTiming,
  type ConnectionTiming,
} from "@traycer/protocol/host-transport/remote/connection-timing";
import {
  sandboxListQueryOptions,
  sandboxRowQueryOptions,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  observeDirectoryReads,
  type DirectoryTiming,
} from "@/lib/host/directory-timing";
import { hostEndpointDecision } from "@/lib/host/transport-key";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { StagedSandboxRunDeps } from "./staged-sandbox-run";
import type { RowTrigger } from "./new-sandbox-start";

type Read = {
  trigger: RowTrigger;
  startMs: number;
  endMs?: number;
};
type Observation = ConnectionTiming & {
  registrationChanges: number;
  invalidated: number;
  outageMs?: number;
  entryMs?: number;
  dialableMs?: number;
  rejection?: "missing" | "offline" | "update-required" | "refused";
  rows: Read[];
  rowCount: number;
  mountedAwake: number;
  mountedConfigured: number;
  awakeMs?: number;
  configuredMs?: number;
  stampMs?: number;
  sessionPresentMs?: number;
  firstStampMs?: number;
  settingsAcceptedMs?: number;
  handoffMs?: number;
};

/** All offsets here share the Create settlement origin, including main's HTTP
 * stamps. The mounted-reader observations never resolve a runner wait. */
export class SandboxStartObservation {
  readonly directory: DirectoryTiming = { counts: {}, reads: [] };
  readonly data: Observation = {
    rows: [],
    rowCount: 0,
    registrationChanges: 0,
    invalidated: 0,
    mountedAwake: 0,
    mountedConfigured: 0,
  };
  private origin = 0;
  private reading = false;
  private stop: (() => void) | undefined;

  begin(deps: StagedSandboxRunDeps, hostId: string, sandboxId: string): void {
    const { auth, directory, userId, queryClient } = deps;
    this.origin = Date.now();
    const data = this.data;
    const stopReads = observeDirectoryReads(
      directory,
      auth,
      this.origin,
      this.directory,
    );
    const stopConnection = observeConnectionTiming(hostId, this.origin, data);
    this.entry(directory.findById(hostId));
    const changes = directory.onChange((entries) =>
      this.entry(entries.find((e) => e.hostId === hostId) ?? null),
    );
    const observeStamp = (
      state: { stamp?: number; report?: SandboxSummary } | undefined,
    ) => {
      if (state?.stamp && state.report?.id === sandboxId) {
        const elapsed = Date.now() - this.origin;
        data.firstStampMs ??= elapsed;
        data.stampMs = elapsed;
      } else delete data.stampMs;
    };
    observeStamp(setup.setupFor(hostId));
    const stopSetup = setup.useSetupAfter.subscribe((current, previous) => {
      const before = previous.get(hostId);
      const after = current.get(hostId);
      if (before?.stamp !== after?.stamp) {
        if (before?.stamp && before.report?.id === sandboxId)
          data.invalidated++;
        observeStamp(after);
      }
      if (after?.proof === null && before?.proof !== null)
        data.outageMs = Date.now() - this.origin;
    });
    const unregister = setup.subscribeHostRegistration(hostId, () => {
      data.registrationChanges++;
    });
    const list = sandboxListQueryOptions(auth, userId, true).queryKey;
    const single = sandboxRowQueryOptions(
      auth,
      userId,
      sandboxId,
      true,
    ).queryKey;
    const stopCache = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== "updated" ||
        event.action.type !== "success" ||
        event.action.manual ||
        !event.query.getObserversCount()
      )
        return;
      if (matchQuery({ queryKey: list, exact: true }, event.query)) {
        this.mounted(
          queryClient
            .getQueryData(list)
            ?.sandboxes.find((item) => item.id === sandboxId),
          hostId,
        );
      } else if (
        !this.reading &&
        matchQuery({ queryKey: single, exact: true }, event.query)
      ) {
        this.mounted(queryClient.getQueryData(single)?.row, hostId);
      }
    });
    this.stop = () => {
      stopCache();
      unregister();
      stopSetup();
      changes.dispose();
      stopConnection();
      stopReads();
    };
  }

  private mounted(
    row: SandboxSummary | null | undefined,
    hostId: string,
  ): void {
    if (!row || row.hostId !== hostId || !setup.needsSetup(row)) return;
    if (this.data.awakeMs === undefined) this.data.mountedAwake = 1;
    if (
      this.data.configuredMs === undefined &&
      row.guestConfigured &&
      row.phase === "ready"
    )
      this.data.mountedConfigured = 1;
  }

  finish(): void {
    this.stop?.();
  }
  mark(
    key:
      | "awakeMs"
      | "configuredMs"
      | "settingsAcceptedMs"
      | "handoffMs"
      | "sessionPresentMs",
  ): void {
    const now = Date.now();
    this.data[key] ??= now - this.origin;
  }

  entry(entry: HostDirectoryEntry | null): void {
    const now = Date.now();
    if (entry) this.data.entryMs ??= now - this.origin;
    const decision = hostEndpointDecision(
      entry,
      entry !== null && hasReadyRemoteSession(entry.hostId),
    );
    if (decision !== null && decision !== "update-required")
      this.data.dialableMs ??= now - this.origin;
    else if (decision === "update-required")
      this.data.rejection ??= "update-required";
    else if (!entry) this.data.rejection ??= "missing";
    else
      this.data.rejection ??=
        entry.websocketUrl === null ? "offline" : "refused";
  }

  startRead(trigger: RowTrigger): () => void {
    this.reading = true;
    const read: Read = { trigger, startMs: Date.now() - this.origin };
    this.data.rowCount++;
    // The log sink keeps twenty elements. Preserve the first and the final
    // approach to handoff even when the boot outlasts that sample.
    if (this.data.rows.length === 20) this.data.rows.splice(1, 1);
    this.data.rows.push(read);
    return () => {
      read.endMs = Date.now() - this.origin;
      this.reading = false;
    };
  }
}
