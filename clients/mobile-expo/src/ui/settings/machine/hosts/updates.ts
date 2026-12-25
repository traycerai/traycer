import { useEffect } from "react";
import { AppState } from "react-native";
import {
  isTargetAnswer,
  mayHaveReachedHost,
  wasUpdateRestartRefusedBeforeEntry,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  HostUpdateInstallResponseV13,
  HostUpdateStoreFloorRefusal,
} from "@traycer/protocol/host/maintenance/index";
import { TASK_STORE_FORMAT_FLOOR_REASON } from "@traycer/protocol/host/store-formats";
import {
  describeCliShellFailure,
  overviewMethodDegrade,
  type OverviewDegradeReason,
} from "@/components/settings/panels/host-overview-model";
import type { CliFloorRemedy } from "@/components/settings/panels/host-overview-cli-floor-remedy";
import {
  describeHostTaskStoreFloorRefusal,
  hostVersionRowRestriction,
  type HostStoreFormatRestriction,
} from "@/components/settings/panels/host-overview-store-formats";
import {
  hostServiceWriteLatches,
  isLiveOverviewIncarnation,
  UPDATE_DISPATCH_UNSEEN_TTL_MS,
  useHostServiceWriteLatchStore,
  type HostUpdateDispatchSlot,
} from "@/components/settings/panels/host-service-write-latch-store";
import type { HostVersionRow } from "@/components/settings/panels/host-version-rows";
import {
  canonicalReadIsLive,
  observationFromCanonicalRead,
} from "@/lib/host/fleet-update/canonical-status-observation";
import {
  projectFleetUpdateView,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";
import {
  deriveLegacyUpdateFacts,
  type LegacyUpdateFacts,
} from "@/lib/host/fleet-update/legacy-update-facts";
import { inFlightUpdateKind } from "@/components/settings/panels/host-overview-status-model";
import { toast } from "../../../shell/toast";
import { rpc } from "../../controls";
import { Held, useCell, useHeld, type CellReading } from "../cell";
import {
  deriveAttemptControl,
  updateHoldsLifecycleGate,
  type BoundDispatchOffer,
} from "../reference/host-lifecycle";
import {
  checkRefutesForceRefusal,
  CLI_FLOOR_RECHECK_MS,
  CLI_TOO_OLD_MESSAGE,
  comparisonBaseline,
  deriveCliFloorAndForceGate,
  describeCheckState,
  describeForceUpdateRefusal,
  describeIncludePreReleasesSource,
  describeIndeterminateDispatch,
  describeInstallRefusal,
  describeSetupNotFinished,
  describeUpdateFailure,
  floorRecheckArmed,
  newerTargetVersion,
  offerableLatestVersion,
  readCheckResponse,
  readCliFloorForVersion,
  resolveCheckboxState,
  resolveRegionDegrade,
  selectSummaryCandidate,
  stickyDegradeFor,
  strandedLineTarget,
  versionSupportsDowngrade,
  versionSupportsStoreFloor,
  visibleVersionRows,
  type HostOverviewAnswerKind,
} from "../reference/host-updates";
import {
  NO_ATTEMPT,
  type Answer,
  type PreReleases,
  type UpdateAttempt,
} from "./live";
import type { HostState } from "./state";

/** How long an accepted update holds the page before it shows progress. */
const ACCEPTED_LATCH_MS = 60_000;
const INSTALLATION_STALE_MS = 60_000;

const noAttempt = new Held(NO_ATTEMPT);
const ownChoice = new Held<PreReleases>("own");

export interface UpdateFacts {
  /** The update running, waiting or last seen on the computer. */
  readonly view: FleetUpdateView | null;
  readonly legacy: LegacyUpdateFacts | null;
  readonly legacyRead: LegacyUpdateFacts | null;
  readonly statusLive: boolean;
  readonly installation: CellReading<Answer<"host.getInstallationInfo">>;
  /** An update is executing, so nothing else may restart the computer. */
  readonly executing: boolean;
  readonly externallyManaged: boolean;
  readonly dispatch: HostUpdateDispatchSlot | null;
  /** An update request was accepted and has not shown progress yet. */
  readonly accepted: boolean;
}

/** What the computer's own reads say about its update. */
export function useUpdateFacts(host: HostState): UpdateFacts {
  const { hostId, status, remote } = host;
  const installation = useCell(
    host.live !== null &&
      remote !== null &&
      status.data !== null &&
      host.supports("host.getInstallationInfo")
      ? host.live.installation
      : null,
  );
  const latches = useHostServiceWriteLatchStore((state) =>
    hostServiceWriteLatches(state.byHost, hostId),
  );
  const data = status.data;
  const live = remote !== null;
  const read = {
    isError: status.failed,
    fetchStatus: status.loading ? ("fetching" as const) : ("idle" as const),
    isStale: false,
    hasLiveSource: live,
  };
  const statusLive = data !== null && canonicalReadIsLive(read);
  const legacyRead =
    data === null || installation.data === null
      ? null
      : deriveLegacyUpdateFacts({
          installation: installation.data,
          runningVersion: data.hostVersion,
          busy: data.busy,
          busySessionCount: data.busySessionCount,
        });
  const installationLive =
    live &&
    installation.at !== null &&
    !installation.failed &&
    (installation.loading ||
      Date.now() - installation.at < INSTALLATION_STALE_MS);
  const legacy = installationLive ? legacyRead : null;
  const observation =
    data === null || status.at === null
      ? null
      : observationFromCanonicalRead({
          hostId,
          status: data,
          dataUpdatedAt: status.at,
          health: read,
          source: "selected",
          legacyFacts: legacy,
        });
  const view =
    observation === null || status.at === null
      ? null
      : projectFleetUpdateView({
          observation,
          nowMs: status.at,
          connected: live,
        });
  return {
    view,
    legacy,
    legacyRead,
    statusLive,
    installation,
    executing: updateHoldsLifecycleGate({
      view,
      observation,
      peerReportedOperation: data?.updateOperation ?? null,
    }),
    externallyManaged: data?.updatesExternallyManaged === true,
    dispatch: latches.updateDispatch,
    accepted: latches.updateInstallAcceptedAt !== null,
  };
}

/** Lets go of what an update request held, on the reference's own timers. */
export function useUpdateLatches(host: HostState, facts: UpdateFacts) {
  const { hostId } = host;
  const acceptedAt = useHostServiceWriteLatchStore(
    (state) =>
      hostServiceWriteLatches(state.byHost, hostId).updateInstallAcceptedAt,
  );
  const progressing = host.status.data?.updateProgress?.state === "updating";
  useEffect(() => {
    if (acceptedAt === null) return;
    const release = () =>
      useHostServiceWriteLatchStore
        .getState()
        .releaseUpdateInstallAccepted(hostId);
    if (progressing) {
      release();
      return;
    }
    const timer = setTimeout(
      release,
      Math.max(0, acceptedAt + ACCEPTED_LATCH_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [acceptedAt, progressing, hostId]);

  const operation = host.status.data?.updateOperation ?? null;
  useEffect(() => {
    useHostServiceWriteLatchStore.getState().observeUpdateDispatchFrame(
      hostId,
      operation === null || operation.kind !== "attempt"
        ? null
        : {
            attemptId: operation.attemptId,
            terminal: operation.execution === "terminal",
          },
    );
  }, [hostId, operation]);

  const dispatchedAt = facts.dispatch?.dispatchedAt ?? null;
  const seen = facts.dispatch?.seen ?? false;
  useEffect(() => {
    if (dispatchedAt === null || seen) return;
    const timer = setTimeout(
      () =>
        useHostServiceWriteLatchStore.getState().clearUpdateDispatch(hostId),
      Math.max(0, dispatchedAt + UPDATE_DISPATCH_UNSEEN_TTL_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [dispatchedAt, seen, hostId]);
}

export interface HostUpdates {
  readonly degrade: OverviewDegradeReason | null;
  readonly answer: {
    readonly text: string;
    readonly kind: HostOverviewAnswerKind;
  };
  readonly remedy: CliFloorRemedy | null;
  readonly checking: boolean;
  /** The first answer, or one replacing it, is still on its way. */
  readonly awaiting: boolean;
  /** The version Update now installs, or null when nothing newer installs. */
  readonly updatable: string | null;
  readonly sending: { readonly version: string | null } | null;
  readonly failure: string | null;
  readonly attemptFailure: string | null;
  readonly rows: readonly HostVersionRow[];
  readonly total: number;
  readonly listed: boolean;
  readonly preReleases: boolean;
  readonly preReleasesWhy: string | null;
  readonly newerDataNotice: boolean;
  readonly stagedOfferable: boolean;
  readonly stagedConfirmation: string | null;
  readonly offer: BoundDispatchOffer | null;
  readonly canActivate: boolean;
  floorFor(version: string | null): boolean;
  setPreReleases(include: boolean): void;
  check(): void;
  install(version: string, acceptLoss: boolean): void;
  installForce(version: string, acceptLoss: boolean): void;
  dispatch(offer: BoundDispatchOffer, force: boolean): void;
}

type Settlement =
  | { readonly kind: "accepted"; readonly attemptId: string | null }
  | { readonly kind: "already-updating" | "indeterminate" | "refused" };

function settle(hostId: string, incarnation: string, settlement: Settlement) {
  const latches = useHostServiceWriteLatchStore.getState();
  if (settlement.kind === "refused" || settlement.kind === "indeterminate") {
    latches.releaseUpdateInstallAccepted(hostId);
    return;
  }
  if (
    settlement.kind === "accepted" &&
    settlement.attemptId !== null &&
    isLiveOverviewIncarnation(incarnation)
  )
    latches.armUpdateDispatch(hostId, {
      attemptId: settlement.attemptId,
      incarnation,
    });
}

function settlementOf(answer: {
  readonly outcome: string;
  readonly attemptId?: string | null;
}): Settlement {
  switch (answer.outcome) {
    case "accepted":
      return { kind: "accepted", attemptId: answer.attemptId ?? null };
    case "already-updating":
      return { kind: "already-updating" };
    case "dispatch-indeterminate":
      return { kind: "indeterminate" };
    default:
      return { kind: "refused" };
  }
}

function sendFailed(error: unknown, hostName: string) {
  if (
    wasUpdateRestartRefusedBeforeEntry(error) &&
    !mayHaveReachedHost(error) &&
    !isTargetAnswer(error)
  ) {
    toast({ message: `${hostName} is already installing an update.` });
    return;
  }
  toast({ message: "Couldn't start the update.", tone: "error" });
}

/** The versions a computer can install and every way to ask for one. */
export function useHostUpdates(
  host: HostState,
  facts: UpdateFacts,
  /** Another change to the computer is running. */
  locked: boolean,
  incarnation: string,
  showAll: boolean,
): HostUpdates {
  const { hostId, name, remote, live, status } = host;
  const attempt = useHeld(live?.attempt ?? noAttempt);
  const choice = useHeld(live?.preReleases ?? ownChoice);
  const checkUnsupported =
    overviewMethodDegrade(host.supports("host.update.check")) ??
    (facts.externallyManaged ? "externally-managed" : null);
  const installUnsupported =
    overviewMethodDegrade(host.supports("host.update.install")) ??
    (facts.externallyManaged ? "externally-managed" : null);
  const asked =
    remote !== null && status.data !== null && checkUnsupported === null;
  const versions = useCell(asked && live ? live.versions.of(choice) : null);
  const check = readCheckResponse(versions.data);
  const manifest = check.manifest;
  const actionable = versions.failed ? null : manifest;
  const runningVersion = status.data?.hostVersion ?? null;
  const platformKey = host.option?.platform ?? null;
  const debt = facts.legacyRead?.activationDebt ?? null;
  const installationLive = facts.legacy !== null;
  const installedVersion = comparisonBaseline(debt, runningVersion);
  const installVersion = remote?.unaryVersion("host.update.install") ?? null;
  const inFlight = inFlightUpdateKind(facts.view) !== null;

  const discovered =
    attempt.discovered !== null &&
    attempt.discovered.reason === "cli-unavailable" &&
    manifest !== null &&
    versions.at !== null &&
    versions.at > attempt.discovered.at
      ? null
      : attempt.discovered;
  const degrade = resolveRegionDegrade({
    installDiscovered: discovered?.reason ?? null,
    checkSticky: check.sticky,
    checkDegrade: checkUnsupported,
    installDegrade: installUnsupported,
  });
  const refusal = checkRefutesForceRefusal({
    refusal: attempt.refusal,
    manifest: actionable,
    checkDataUpdatedAt: versions.at ?? 0,
    checkSucceeded: versions.data !== null && !versions.failed,
    checkIsPlaceholderData: false,
    platformKey,
    hostName: name,
  })
    ? null
    : attempt.refusal;
  const retained =
    attempt.retained?.hostVersion === runningVersion ? attempt.retained : null;
  const held = live?.attempt ?? null;
  const dropSetup = inFlight && attempt.retained?.setupNotFinished === true;
  useEffect(() => {
    if (dropSetup && held !== null) held.set({ ...held.get(), retained: null });
  }, [dropSetup, held]);

  const patch = (change: Partial<UpdateAttempt>) =>
    held?.set({ ...held.get(), ...change });
  const restrictionFor = (
    version: string,
  ): HostStoreFormatRestriction | null => {
    const floor = retained?.storeFloor ?? null;
    return hostVersionRowRestriction({
      offer: {
        version,
        publishedFormats:
          actionable?.versions.find((entry) => entry.version === version)
            ?.storeFormats ?? null,
        runningVersion,
        storeFormats: status.data?.storeFormats ?? null,
        install: status.data?.install ?? null,
        installSupportsStoreFloor: versionSupportsStoreFloor(installVersion),
      },
      chatRefusal: floor?.targetVersion === version ? floor : null,
      taskStoreRefused: retained?.taskStoreFloorVersion === version,
    });
  };

  const attemptFailure =
    retained?.message ??
    describeUpdateFailure({
      refusal,
      manifest: actionable,
      platformKey,
      failure: attempt.failure,
      hostName: name,
    });
  const failure =
    attemptFailure ??
    describeUpdateFailure({
      refusal: null,
      manifest: actionable,
      platformKey,
      failure: check.transient,
      hostName: name,
    });
  const targetVersion = newerTargetVersion({
    manifest,
    installedVersion,
    source: check.source,
  });
  const candidate = selectSummaryCandidate({
    manifest: actionable,
    installedVersion,
    platformKey,
    source: check.source,
  });
  const managed =
    facts.installation.data?.status === "managed"
      ? facts.installation.data
      : null;
  const stagedVersion = facts.legacy?.stagedWait?.stagedVersion ?? null;
  const { cliFloor, stagedEntryOfferable, remedy } = deriveCliFloorAndForceGate(
    {
      manifest: actionable,
      summaryCandidate: candidate,
      stagedVersion,
      platformKey,
      cliManifest: managed?.cliManifest ?? null,
      hostName: name,
    },
  );
  const recheck = floorRecheckArmed({ enabled: asked, degrade, cliFloor });
  const refreshVersions = versions.refresh;
  useEffect(() => {
    if (!recheck) return;
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void refreshVersions();
    }, CLI_FLOOR_RECHECK_MS);
    return () => clearInterval(timer);
  }, [recheck, refreshVersions]);

  const upToDate =
    manifest !== null && installedVersion !== null && targetVersion === null;
  const latest = offerableLatestVersion(candidate);
  const updatable =
    latest !== null && restrictionFor(latest) === null ? latest : null;
  const rows = visibleVersionRows({
    manifest: actionable,
    installedVersion,
    platformKey,
    showAll,
    supportsDowngrade: versionSupportsDowngrade(installVersion),
    storeRestrictionForVersion: restrictionFor,
  });
  const answer = describeCheckState({
    manifest,
    unreachable: versions.failed && versions.data === null,
    checkFailed: check.transient !== null || versions.failed,
    hostName: name,
    upToDate,
    activationDebt:
      debt === null
        ? null
        : {
            installedVersion: debt.installedVersion,
            live: installationLive && facts.statusLive,
          },
    remedy,
    offerable: updatable !== null,
    targetVersion: updatable ?? targetVersion,
    strandedOnLine: strandedLineTarget({
      upToDate,
      manifest,
      installedVersion,
      source: check.source,
    }),
    installedVersion,
  });
  const writable =
    host.route.kind === "registry" || host.route.kind === "sandbox";
  const mayWrite = writable && host.canEdit;
  const stagedRestriction =
    stagedVersion === null ? null : restrictionFor(stagedVersion);

  const refreshReads = () => {
    void live?.status.reread();
    void live?.installation.reread();
  };
  const install = async (
    version: string,
    force: boolean,
    acceptLoss: boolean,
  ) => {
    if (remote === null || held === null || !mayWrite) return;
    if (held.get().sending !== null) return;
    const restriction = restrictionFor(version);
    if (
      restriction !== null &&
      (!acceptLoss ||
        restriction.kind === "pending" ||
        restriction.kind === "floor-unsupported")
    ) {
      patch({
        refusal: null,
        retained: {
          hostVersion: runningVersion,
          message: restriction.detail ?? restriction.reason,
          storeFloor: retained?.storeFloor ?? null,
          taskStoreFloorVersion: retained?.taskStoreFloorVersion ?? null,
          setupNotFinished: false,
        },
      });
      return;
    }
    patch({ refusal: null, retained: null, sending: { version } });
    useHostServiceWriteLatchStore.getState().armUpdateInstallAccepted(hostId);
    try {
      const response = await rpc(remote, "host.update.install", {
        version,
        force,
        acceptStoreFormatLoss: acceptLoss,
      });
      settle(hostId, incarnation, settlementOf(response));
      patch(installAnswer(response, version, name, runningVersion));
      if (response.outcome === "cli-unavailable") void refreshVersions();
    } catch (error) {
      if (mayHaveReachedHost(error)) {
        patch({ failure: null });
        toast({ message: describeIndeterminateDispatch(null, name) });
      } else {
        settle(hostId, incarnation, { kind: "refused" });
        sendFailed(error, name);
      }
    } finally {
      patch({ sending: null });
      refreshReads();
    }
  };

  const bound = async (offer: BoundDispatchOffer, force: boolean) => {
    if (remote === null || held === null || !mayWrite) return;
    if (held.get().sending !== null) return;
    patch({ refusal: null, sending: { version: null } });
    useHostServiceWriteLatchStore.getState().armUpdateInstallAccepted(hostId);
    const request = {
      attemptId: offer.attemptId,
      force,
      ...(offer.attemptPosition === null
        ? {}
        : { expected: offer.attemptPosition }),
    };
    try {
      const response =
        offer.intent === "activate"
          ? await rpc(remote, "host.update.activate", request)
          : await rpc(remote, "host.update.continue", request);
      settle(hostId, incarnation, settlementOf(response));
      switch (response.outcome) {
        case "accepted":
          patch({ failure: null });
          toast({
            message:
              offer.targetVersion === null
                ? `Updating ${name}`
                : `Updating ${name} to v${offer.targetVersion}`,
            tone: "success",
          });
          break;
        case "already-updating":
          patch({ failure: null });
          toast({ message: `${name} is already installing an update.` });
          break;
        case "dispatch-indeterminate":
          patch({ failure: null });
          toast({
            message: describeIndeterminateDispatch(response.reason, name),
          });
          break;
        default:
          toast({
            message:
              response.reason === "cli-too-old"
                ? CLI_TOO_OLD_MESSAGE
                : response.reason === "setup-not-finished"
                  ? describeSetupNotFinished(name)
                  : `${describeCliShellFailure("cli-failed", name)} (${response.reason})`,
            tone: "error",
          });
      }
    } catch (error) {
      if (mayHaveReachedHost(error)) {
        patch({ failure: null });
        toast({ message: describeIndeterminateDispatch(null, name) });
      } else {
        settle(hostId, incarnation, { kind: "refused" });
        sendFailed(error, name);
      }
    } finally {
      patch({ sending: null });
      refreshReads();
    }
  };

  const canActivate = mayWrite && host.supports("host.update.activate");
  const offer = deriveAttemptControl({
    usable: facts.statusLive,
    view: facts.view,
    canActivate,
    canContinue: mayWrite && host.supports("host.update.continue"),
  });
  return {
    degrade,
    answer,
    remedy,
    checking: versions.loading,
    awaiting: versions.loading || (asked && versions.data === null),
    updatable: locked || !mayWrite ? null : updatable,
    sending: attempt.sending,
    failure,
    attemptFailure,
    rows,
    total: manifest?.versions.length ?? 0,
    listed: actionable !== null,
    preReleases: resolveCheckboxState(
      choice === "own" ? undefined : choice === "include",
      check.effectiveIncludePreReleases,
    ),
    preReleasesWhy: describeIncludePreReleasesSource(
      check.source,
      installedVersion,
    ),
    newerDataNotice: rows.some((row) => row.storeFormatConfirmation !== null),
    stagedOfferable:
      stagedEntryOfferable &&
      (stagedRestriction === null || stagedRestriction.confirmation !== null),
    stagedConfirmation: stagedRestriction?.confirmation ?? null,
    offer: degrade === null ? offer : null,
    canActivate,
    floorFor: (version) =>
      readCliFloorForVersion(actionable, platformKey, version) !== null,
    setPreReleases: (include) =>
      live?.preReleases.set(include ? "include" : "exclude"),
    check() {
      patch({ refusal: null, retained: null });
      void refreshVersions();
    },
    install: (version, acceptLoss) => void install(version, false, acceptLoss),
    installForce(version, acceptLoss) {
      const text = describeForceUpdateRefusal({
        manifest: actionable,
        version,
        platformKey,
        hostName: name,
      });
      if (text === null) {
        void install(version, true, acceptLoss);
        return;
      }
      patch({
        refusal: { version, text, checkDataUpdatedAt: versions.at ?? 0 },
      });
    },
    dispatch: (next, force) => void bound(next, force),
  };
}

/** What the page keeps of an install's answer, saying what a toast should. */
function installAnswer(
  response: HostUpdateInstallResponseV13,
  version: string,
  hostName: string,
  hostVersion: string | null,
): Partial<UpdateAttempt> {
  switch (response.outcome) {
    case "accepted":
      toast({
        message: `Updating ${hostName} to v${version}`,
        tone: "success",
      });
      return { failure: null };
    case "already-updating":
      toast({ message: `${hostName} is already installing an update.` });
      return { failure: null };
    case "dispatch-indeterminate":
      toast({
        message: describeIndeterminateDispatch(response.reason, hostName),
      });
      return { failure: null };
    case "externally-managed":
    case "cli-unavailable": {
      const reason = stickyDegradeFor(response.outcome);
      return reason === null ? {} : { discovered: { reason, at: Date.now() } };
    }
    case "cli-failed":
      return refusedInstall(
        response.reason,
        response.storeFloor,
        version,
        hostName,
        hostVersion,
      );
  }
}

function refusedInstall(
  reason: string | null,
  storeFloor: HostUpdateStoreFloorRefusal | null,
  version: string,
  hostName: string,
  hostVersion: string | null,
): Partial<UpdateAttempt> {
  const tasks =
    storeFloor === null && reason === TASK_STORE_FORMAT_FLOOR_REASON;
  const message = tasks
    ? describeHostTaskStoreFloorRefusal(version, hostVersion)
    : describeInstallRefusal(reason, storeFloor, hostName);
  if (message === null) return { failure: "cli-failed" };
  return {
    failure: null,
    retained: {
      hostVersion,
      message,
      storeFloor,
      taskStoreFloorVersion: tasks ? version : null,
      setupNotFinished: storeFloor === null && reason === "setup-not-finished",
    },
  };
}
