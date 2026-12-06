import {
  credentialProvisionForResult,
  formatCredentialProvisionNote,
  maybeProvisionCredential,
} from "../host/install-auth";
import { baseDispatchAckReason } from "@traycer/protocol/config/host-update-ack-reason";
import { reportBoundedWait } from "../runner/bounded-wait-progress";
import type { CommandFn, CommandResult } from "../runner/runner";
import {
  runHostUpdate,
  type HostUpdateOriginBindingArgs,
  type HostUpdateRunOutcome,
  type LegacyHostUpdateResult,
} from "../host/update-run";

// `traycer host update [--version X] [--force]` - the THIN SHELL.
//
// Argument parsing, the `LegacyHostUpdateResult` projection and the human
// summary live here; the run itself is `host/update-run.ts`, which owns the
// advisory plan, the under-lock claim selection, the record writer, every arm
// and the dispatch ACK. This file must never import `host/update-executor.ts`
// directly - the admission fence in
// `host/__tests__/update-executor.test.ts` pins that the released command
// surface reaches the executor only through its dedicated owner.
//
// Legacy wire-contract compat: Desktop's `host-management-ipc.ts` runs `host
// update`'s stdout through `projectInstallResult`, which reads a FLAT legacy
// shape off `data` and silently degrades every field to a fallback ("", 0,
// "none") if the shape changes. Desktop no longer shells `host update` for its
// own updates - it runs `host download` and applies itself - so this boundary
// exists for `--json` consumers and the human summary alone. Remove only when
// that projection is deleted.
export interface HostUpdateArgs {
  /** Explicit installs may downgrade; automatic update callers never opt in. */
  readonly allowDowngrade: boolean;
  readonly force: boolean;
  readonly requireCooperativeStop?: true;
  readonly checkedBusyUpdate?: true;
  /** See `HostUpdateRunArgs.acceptStoreFormatLoss`. Forwarded verbatim. */
  readonly acceptStoreFormatLoss: boolean;
  /** `null` stages the latest registry version; an explicit value is a pin. */
  readonly versionRequest?: string | null;
  /**
   * Correlation nonce for the dispatch ACK. A nonce, never a token: it grants
   * nothing, so argv is a legitimate carrier. The child stamps it into the
   * sibling ACK file once its claim is durable (or once it has decided there
   * is no attempt to name), and the resolver accepts an ACK only when the
   * nonce matches one it minted for a child it spawned.
   */
  readonly ackNonce: string | null;
  /**
   * The bound intent, exactly as it arrived on argv (Plan D16). Raw all the
   * way through to `runHostUpdate`, which refuses an illegal value with a CLI
   * error a caller can read - and does so on the far side of its dispatch-ACK
   * stamper, so the refusal still reaches the dispatching host.
   */
  readonly intent: string | null;
  /** The attempt id a bound intent is bound to. */
  readonly expectAttempt: string | null;
  /**
   * The generation and sequence the DISPATCHER observed, raw like `intent`
   * and for the same reason - `runHostUpdate` refuses a malformed value on
   * the far side of its dispatch-ACK stamper, so the refusal still reaches
   * the host that spawned this. Both or neither; absent means a dispatcher
   * that predates them, which keeps today's behaviour.
   */
  readonly expectGeneration: string | null;
  readonly expectSequence: string | null;
  readonly originBindingArgs?: HostUpdateOriginBindingArgs;
}

export type {
  LegacyHostUpdateResult,
  LegacyHostUpdateServiceLifecycle,
} from "../host/update-run";

export function buildHostUpdateCommand(args: HostUpdateArgs): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    const environment = ctx.runtime.environment;
    ctx.runtime.logger.info("Host update command started", {
      environment,
      force: args.force,
    });
    const outcome = await runHostUpdate(
      {
        environment,
        logger: ctx.runtime.logger,
        onProgress: (info) => ctx.progress(info),
        // `humanRequired` goes through `--no-progress` and `--quiet` and is
        // silent in JSON mode, where a progress line says it instead.
        onUpdateLockWait: (notice) => {
          ctx.output.humanRequired(notice);
          if (ctx.runtime.json) reportBoundedWait(notice);
        },
        lockWaitMs: null,
        versionRequest: args.versionRequest ?? null,
        allowDowngrade: args.allowDowngrade,
        force: args.force,
        ...(args.requireCooperativeStop === true
          ? { requireCooperativeStop: true as const }
          : {}),
        ...(args.checkedBusyUpdate === true
          ? { checkedBusyUpdate: true as const }
          : {}),
        acceptStoreFormatLoss: args.acceptStoreFormatLoss,
        ackNonce: args.ackNonce,
        // RAW. The pairing rule and the legal-value check live inside the run,
        // after its dispatch-ACK stamper exists: a run dispatched with a nonce
        // and an unusable intent pair must still answer the host that is
        // waiting on it, and a refusal thrown out here could not.
        intent: args.intent,
        expectAttempt: args.expectAttempt,
        expectGeneration: args.expectGeneration,
        expectSequence: args.expectSequence,
        ...(args.originBindingArgs === undefined
          ? {}
          : { originBindingArgs: args.originBindingArgs }),
        registryClient: null,
        verifyBudgetMs: null,
        verifyPollIntervalMs: null,
      },
      process.env,
    );
    ctx.runtime.logger.info("Host update command completed", {
      environment,
      version: outcome.legacy.version,
      changed: outcome.legacy.previousVersion !== outcome.legacy.version,
      // `changed` compares versions, so a restart that revived a stopped host
      // onto already-installed bytes logs `changed:false`; the action is the
      // fact that distinguishes that run from a true no-op.
      postSwapAction: outcome.legacy.serviceLifecycle.postSwapAction,
      startedStoppedHost: outcome.startedStoppedHost,
      releasedReason: outcome.releasedReason,
      hasPostSwapError: outcome.legacy.serviceLifecycle.postSwapError !== null,
    });
    // Version hold: nothing to do here. A DOWNGRADE's hold is written by the
    // committer's post-swap observer inside `installHostDowngradeInSegment`
    // (via `holdVersionOnSwapCommitted`), at the true successful-swap boundary
    // UNDER the mutation lock and BEFORE the post-swap bookkeeping/health
    // verification that may reject with the bytes already committed - so it
    // survives that T6 failure and cannot be stomped by a racing post-return
    // write. A FORWARD `host update` writes nothing: it installs a new instance
    // whose `installId` no longer matches any held record, which the consulting
    // gate treats as inert (the hold is set-only, never cleared - see
    // `held-host-version`).
    // The activation arm can start installed bytes that never ran after a
    // sign-in. Borrowed apply legs remain inside this run's lifecycle lock;
    // this outer command owns the credential probe after that run returns.
    const credentialProvision =
      outcome.startedStoppedHost &&
      outcome.legacy.serviceLifecycle.postSwapAction !== "none" &&
      outcome.legacy.serviceLifecycle.postSwapError === null
        ? await maybeProvisionCredential(ctx, "start", null)
        : null;
    const note = formatCredentialProvisionNote(credentialProvision);
    const human = humanSummary(outcome);
    return {
      data: {
        ...outcome.legacy,
        credentialProvision: credentialProvisionForResult(credentialProvision),
      },
      human: note === null ? human : `${human}; ${note}`,
      exitCode: 0,
    };
  };
}

function humanSummary(outcome: HostUpdateRunOutcome): string {
  const legacy = outcome.legacy;
  // D-51, before every other reading: the run left a NON-RELEASE host alone.
  // It is a no-op, so it must not read as one of the update sentences - but a
  // bare "no-op" would hide the only fact that explains it, which is that the
  // process serving is not the artifact the record names and this command
  // does not replace a developer's build.
  if (outcome.foreignRuntimeVersion !== null) {
    return `host already at ${legacy.version} (no-op); the running host is ${outcome.foreignRuntimeVersion}, not a release build, so nothing was activated`;
  }
  if (outcome.releasedReason !== null) {
    // Compared on the BASE reason (Q26, third site). The release reason may
    // arrive as `<base>-stale-attempt-closed` when the decline also closed an
    // interrupted attempt it would otherwise have stranded; the base decides
    // what the operator is told, the suffix adds one clause. Without the
    // strip, a successful no-op run exits 0 while printing "did not claim an
    // attempt (nothing-to-do-stale-attempt-closed)" - a sentence that reads
    // as a failure. The two `update-run.ts` arms and the GUI's arm set
    // already strip; this was the last `===` against the raw string.
    const base = baseDispatchAckReason(outcome.releasedReason);
    const closedStale = base !== outcome.releasedReason;
    if (base === "nothing-to-do") {
      return closedStale
        ? `host already at ${legacy.version} (no-op); an interrupted update record was also cleaned up`
        : `host already at ${legacy.version} (no-op)`;
    }
    // The RUNNING host, never the installed version (Q5 defect 3). "host stays
    // at 1.4.3" named the bytes on disk and read as an assurance about the
    // machine - which is how a box with nothing running reported itself as
    // fine. A bound verb that declines over a stopped host does not reach
    // here at all any more; it exits non-zero from the run.
    return `host update did not claim an attempt (${outcome.releasedReason}); ${runningState(outcome)}`;
  }
  // The activation arm's `no-live-host` reading: the target was already
  // installed, nothing was serving it, and the run's whole act was to bring
  // the host up. `previousVersion` equals `version` there because no running
  // version existed to name, so it has to be read BEFORE the equality test
  // below, which would otherwise report a run that revived a stopped host as
  // having done nothing (the 2026-09-27 staging outage: "already at ...
  // (no-op)" printed while the host it had just started was booting).
  //
  // Decided from the run's OWN fact, not from the version equality: a live
  // host publishing the catalog version under a record whose runtime stamp
  // differs is debt with `previousVersion === version` too, and that run
  // REPLACED a running host rather than starting a stopped one.
  if (outcome.startedStoppedHost) {
    // "attempted", not "started", when the service did not converge: a
    // restart that failed may have left no host running at all.
    return legacy.serviceLifecycle.postSwapError !== null
      ? `attempted to start host ${legacy.version} (it was installed but not running); service did not converge: ${legacy.serviceLifecycle.postSwapError}`
      : `started host ${legacy.version}; it was installed but not running`;
  }
  if (
    legacy.serviceLifecycle.postSwapAction === "restart" &&
    legacy.previousVersion === legacy.version
  ) {
    // A live host was replaced by the installed build of the SAME version
    // string (runtime stamp differed, or another build of the same release).
    return legacy.serviceLifecycle.postSwapError !== null
      ? `attempted to restart host ${legacy.version} onto the installed build; service did not converge: ${legacy.serviceLifecycle.postSwapError}`
      : `restarted host ${legacy.version} onto the installed build`;
  }
  if (legacy.previousVersion === legacy.version) {
    return `host already at ${legacy.version} (no-op)`;
  }
  if (legacy.serviceLifecycle.postSwapError !== null) {
    return `updated host to ${legacy.version}; service did not converge: ${legacy.serviceLifecycle.postSwapError}`;
  }
  return `updated host ${legacy.previousVersion ?? "?"} → ${legacy.version}`;
}

/** What is SERVING, for a run that changed nothing and must say so. */
function runningState(outcome: HostUpdateRunOutcome): string {
  return outcome.runningVersion === null
    ? `no host is running (${outcome.legacy.version} is installed)`
    : `the running host is ${outcome.runningVersion}`;
}
