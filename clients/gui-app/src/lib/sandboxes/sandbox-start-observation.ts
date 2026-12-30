import { appLogger } from "@/lib/logger";
import { followOpening } from "./awake-session-timing";
import type { SandboxDeliveryOutcome } from "./sandbox-delivery-timing";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { matchQuery } from "@tanstack/react-query";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import {
  connectionSamples,
  observeConnectionTiming,
  type ConnectionTiming,
} from "@traycer/protocol/host-transport/remote/connection-timing";
import {
  sandboxListQueryOptions,
  sandboxRowQueryOptions,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  observeAnswers,
  observeDirectoryReads,
  type DirectoryTiming,
  type DirectoryAnswers,
} from "@/lib/host/directory-timing";
import { hostEndpointDecision } from "@/lib/host/transport-key";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { StagedSandboxRunDeps } from "./staged-sandbox-run";
import type { RowTrigger } from "./new-sandbox-start";

let nextAttempt = 0;
type Outcome = SandboxDeliveryOutcome | "superseded";
type Read = {
  read: number;
  verdict?: "failed" | "empty" | "stale" | "rejected" | "unknown" | "accepted";
  source?: "row" | "list";
  trigger: RowTrigger;
  startMs: number;
  endMs?: number;
};
type Observation = ConnectionTiming & {
  startOrdinal?: number;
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
  private reading = false;
  private stop: (() => void) | undefined;
  private origin = 0;
  private attempt = 0;
  private release: (() => void) | undefined;
  private stopConnection: (() => void) | undefined;
  private listing: DirectoryAnswers | undefined;
  private readonly rowReads: Read[] = [];
  private readonly builds: { step: "hint1" | "hint2"; builtMs: number }[] = [];
  private ended = false;
  private handedOff = false;
  private driving = true;
  private outcome: Outcome | undefined;
  awakeWokenBy: RowTrigger | undefined;
  awakeRowSource: "row" | "list" | undefined;
  listingInFlightAtConfig: boolean | undefined;

  configured(directory: StagedSandboxRunDeps["directory"]): void {
    this.listingInFlightAtConfig = directory.isRefreshing();
  }

  request(id: string): void {
    this.attempt = ++nextAttempt;
    this.data.startOrdinal = this.attempt;
    this.release = followOpening(id, {
      hint: (step) => {
        if (this.stopConnection) this.builds.push({ step, builtMs: Date.now() - this.origin });
      },
      finish: (outcome) => {
        // The delivery hook also calls "withdrawn" for the initial
        // creating phase, before it has a delivery to time.
        if (!this.handedOff && outcome === "withdrawn") return;
        this.outcome = outcome;
        if (!this.driving) this.emit(outcome);
      },
    });
  }

  handoff(): void {
    this.handedOff = true;
  }

  settle(outcome: Outcome): void {
    this.driving = false;
    this.stop?.();
    this.stop = undefined;
    if (this.handedOff && !this.outcome) return;
    this.emit(this.outcome ?? outcome);
  }

  private emit(outcome: Outcome): void {
    if (this.ended) return;
    this.ended = true;
    this.release?.();
    this.stopConnection?.();
    this.stopConnection = undefined;
    const attempt = this.attempt;
    if (!attempt) return;
    const totalMs = this.origin ? Date.now() - this.origin : null;
    // One deferred batch. Flat records survive the desktop logger's array
    // and nesting limits. The pending and host identifiers never enter it.
    setTimeout(() => {
      const { dials, hints, ...demand } = connectionSamples(this.data);
      const { rows: _rows, ...marks } = this.data;
      appLogger.info("[awake-session] start", {
        attempt, outcome, totalMs, ...demand,
        awakeWokenBy: this.awakeWokenBy ?? null,
        awakeRowSource: this.awakeRowSource ?? null,
        listingInFlightAtConfig: this.listingInFlightAtConfig ?? null,
      });
      appLogger.info("[awake-session] marks", { attempt, ...marks });
      for (const read of this.rowReads)
        appLogger.info("[awake-session] row", { attempt, ...read });
      for (const answer of this.listing?.answers ?? [])
        appLogger.info("[awake-session] directory", { attempt, ...answer });
      for (const dial of dials)
        appLogger.info("[awake-session] dial", {
          attempt,
          ...dial,
          result: dial.result ?? "unfinished",
        });
      for (const build of this.builds)
        appLogger.info("[awake-session] built", { attempt, ...build });
      for (const hint of hints)
        appLogger.info("[awake-session] hint", { attempt, ...hint });
    }, 0);
  }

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
    this.listing = observeAnswers(directory, hostId, this.origin);
    this.stopConnection = observeConnectionTiming(hostId, this.origin, data);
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
      this.listing?.stop();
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
    this.settle("interrupted");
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

  rowResult(verdict: Read["verdict"], source: Read["source"]): void {
    const read = this.rowReads.at(-1);
    if (read) {
      read.verdict = verdict;
      if (source) read.source = source;
    }
  }

  startRead(trigger: RowTrigger): () => void {
    this.reading = true;
    const read: Read = { read: this.rowReads.length + 1, trigger, startMs: Date.now() - this.origin };
    this.rowReads.push(read);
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
