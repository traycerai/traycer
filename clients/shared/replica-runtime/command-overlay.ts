/**
 * The write path as an overlay on the read model.
 *
 * Mutations do not write into the replica. They are issued as commands with
 * client-generated ids, held in a queue that survives a disconnect, and
 * PROJECTED over the authoritative rows until the authority answers. The
 * replica stays a pure function of what the authority has said, which is what
 * makes a rejection recoverable instead of a rollback.
 *
 * Two things this interface refuses to let a caller do:
 *
 * 1. **Silently roll back.** A rejected or superseded command keeps its intent
 *    and gains an authoritative reason. Snapping the row back to the server
 *    value with no trace is the behaviour being replaced.
 * 2. **Claim epic-global durability.** A commit is HOST-committed. Shared epics
 *    have several participants whose hosts write the same epic, and until
 *    record replication exists the inter-host plane is CRDT last-writer-wins
 *    through cloud rooms - so a remote host's concurrent write can supersede a
 *    locally committed command. That is what `"superseded"` is for, and why the
 *    committed arm names the host that committed it.
 */
import type { RuntimeEnvironment, RuntimeTimer } from "./runtime-environment";

/**
 * Client-generated, and generated BEFORE the first send.
 *
 * It is the dedupe key: a retry after a reconnect carries the same id, so the
 * authority can recognise the second delivery of a command it already applied.
 * A server-assigned id cannot do this, because the case that needs deduping is
 * exactly the one where the client never learned the id.
 */
export type CommandId = string;

/**
 * Injected rather than calling `crypto.randomUUID()` inline: the runtime is
 * worker-portable and must not assume which globals its host provides, and a
 * deterministic factory is what lets a replay harness assert on ids at all.
 */
export interface CommandIdFactory {
  next(): CommandId;
}

export type CommandState =
  /** Issued, unanswered. The overlay is applied. */
  | "pending"
  /**
   * The serving host applied it. Host-terminal, but not globally terminal: a
   * later cross-host merge may still move this record to `superseded`.
   */
  | "committed"
  /** The authority refused it. Terminal; the intent is retained. */
  | "rejected"
  /** Retired locally before dispatch because its original precondition failed. */
  | "abandoned"
  /**
   * Another writer's change won. Terminal; the intent is retained.
   *
   * Not a synonym for rejected: nothing was wrong with the command, and the
   * user's next action is usually to reapply it rather than to correct it.
   */
  | "superseded";

export type CommandResolution =
  | { readonly kind: "abandoned" }
  | {
      readonly kind: "committed";
      /**
       * Which host committed it. Present because the commit is that host's
       * statement, not the epic's - UX copy derived from this must say
       * host-committed and must never imply epic-global durability.
       */
      readonly hostId: string;
      /** `null` for released unary contracts that do not return a revision. */
      readonly entityVersion: number | null;
    }
  | {
      readonly kind: "rejected";
      /** Machine-readable, from the authority. */
      readonly code: string;
      /** Human-readable, from the authority. Never synthesised client-side. */
      readonly reason: string;
      /**
       * Whether reissuing the same intent could succeed. A precondition failure
       * is retryable after a refresh; a permission denial is not.
       */
      readonly retryable: boolean;
    }
  | {
      readonly kind: "superseded";
      readonly observedAtMs: number;
      /**
       * How the supersession was detected - a CRDT merge from a remote host, a
       * newer row revision on the record lane. Recorded because the two have
       * different explanations for the user.
       */
      readonly via: string;
    };

export type CommandDeliveryState =
  /** Waiting for the first send or an explicit reconnect drain. */
  | "queued"
  /** One transport attempt currently owns the command. */
  | "sending"
  /**
   * The request may have reached an unnegotiated host. Never auto-retried: the
   * overlay waits for an echo/TTL verdict until the user explicitly retries.
   */
  | "unknown-outcome"
  /** The command has a resolution. */
  | "settled";

export interface CommandRecord<TIntent> {
  readonly commandId: CommandId;
  /**
   * What the user asked for, retained verbatim through every terminal state.
   * This is the field that makes "never silent rollback" true: a rejected
   * command still knows what it was trying to do, so it can be shown, retried,
   * or copied out.
   */
  readonly intent: TIntent;
  readonly state: CommandState;
  readonly delivery: CommandDeliveryState;
  readonly issuedAtMs: number;
  /** Send attempts so far. >1 means it survived at least one disconnect. */
  readonly attempts: number;
  /**
   * The revision the caller believes it is editing, or `null` for a blind
   * write. Guards against the SERVING HOST's revision only - it says nothing
   * about a concurrent remote host, which is what `"superseded"` covers.
   */
  readonly expectedEntityVersion: number | null;
  /** Non-null exactly when {@link state} is not `"pending"`. */
  readonly resolution: CommandResolution | null;
  /**
   * Present once an attempt of it may have run at the authority, whatever the
   * attempts after it did. Until the command settles its outcome is unknown,
   * also while a retry of it is queued or under way.
   */
  readonly mayHaveRun?: true;
}

/**
 * Whether a command still owes something, so that a session holding it has
 * work to lose. A pending command (an unknown outcome included) owes the
 * host's answer. A rejected or superseded one, an expired unknown outcome
 * included, owes the person a look: it raises the pill's alert until it is
 * dismissed. A committed or abandoned command owes nothing.
 *
 * Every reader that asks "is there unfinished write work" uses this one
 * predicate (the body-carry manifest's completeness, eviction, `isClean`), so
 * they cannot drift apart.
 */
export function commandOwesWork(record: CommandRecord<unknown>): boolean {
  switch (record.state) {
    case "pending":
    case "rejected":
    case "superseded":
      return true;
    case "committed":
    case "abandoned":
      return false;
  }
}

/**
 * Whether nobody knows if a pending command was applied: it waits for the
 * person to decide on it, or an attempt of it may have run and a retry is
 * queued or under way.
 */
export function commandOutcomeUnknown(record: CommandRecord<unknown>): boolean {
  return (
    record.state === "pending" &&
    (record.delivery === "unknown-outcome" || record.mayHaveRun === true)
  );
}

export interface CommandEnqueueRequest<TIntent> {
  readonly intent: TIntent;
  readonly expectedEntityVersion: number | null;
}

export type AdoptedCommand<TIntent> = Pick<
  CommandRecord<TIntent>,
  "commandId" | "intent" | "issuedAtMs" | "attempts" | "expectedEntityVersion"
>;

export interface CommandQueue<TIntent> {
  /** Mints an id, records the command as pending, and attempts a send. */
  enqueue(
    request: CommandEnqueueRequest<TIntent>,
  ): CommandRecord<TIntent> | null;

  /**
   * Install the previous owner's ordered prefix on an empty queue. The caller
   * must prove these commands never reached its send gate. They keep their
   * original IDs and wait behind an explicit activation, including on reconnect.
   * The caller owns validation and stamping before each adopted send.
   */
  adoptQueuedPrefix(commands: readonly AdoptedCommand<TIntent>[]): boolean;

  /** Release the staged prefix after the replacement owns its sends. */
  activateAdoptedPrefix(): void;

  /**
   * Re-send everything still pending, in issue order.
   *
   * Order matters: two renames of one row applied out of order leave the wrong
   * title. Dedupe by {@link CommandId} on the authority side is what makes
   * re-sending safe.
   */
  retryPending(): void;

  /** Explicit user retry, including an `unknown-outcome` command. */
  retry(commandId: CommandId): void;

  /**
   * Notes on a pending command that the attempt now ending may have run
   * ({@link CommandRecord.mayHaveRun}). It publishes nothing: the attempt's
   * end, which follows, does.
   */
  noteMayHaveRun(commandId: CommandId): void;

  /** Record the authority's answer. Idempotent per command id. */
  resolve(commandId: CommandId, resolution: CommandResolution): void;

  /**
   * {@link resolve} for several commands as one change: each resolution is
   * recorded before any listener hears of them and before the next send can
   * start, so one observation that settles several commands cannot let a
   * stale one among them go out in between.
   */
  resolveAll(
    resolutions: readonly {
      readonly commandId: CommandId;
      readonly resolution: CommandResolution;
    }[],
  ): void;

  /**
   * Drop a terminal command the user has acknowledged.
   *
   * Only terminal commands may be discarded - discarding a pending one would
   * remove the overlay while the write is still in flight, which is a silent
   * rollback wearing a different hat.
   */
  discard(commandId: CommandId): void;

  /** Every command not yet discarded, in issue order. */
  list(): readonly CommandRecord<TIntent>[];

  /** Pending only - leg (iv) of a sync indicator's inputs. */
  pending(): readonly CommandRecord<TIntent>[];

  /**
   * Terminal-but-unacknowledged. A green sync indicator must never hide a
   * non-empty answer here.
   */
  unacknowledged(): readonly CommandRecord<TIntent>[];

  subscribe(listener: () => void): () => void;

  /** Terminal. Pending commands are dropped; the caller has already decided. */
  dispose(): void;
}

/**
 * Projects pending commands over an authoritative projection.
 *
 * Pure and total: same base plus same commands gives the same output, with no
 * hidden state. That is what lets the overlay be reapplied on every projection
 * instead of being maintained incrementally beside one - the incremental
 * version has to agree with the full one, and nothing keeps two
 * implementations of the same rule in agreement.
 *
 * Applied to the rows components READ, and before any derived structure is
 * built from them, so a pending reparent restructures the tree for free rather
 * than needing the tree patched a second time.
 */
export interface CommandOverlay<TProjection, TIntent> {
  apply(
    base: TProjection,
    commands: readonly CommandRecord<TIntent>[],
  ): TProjection;
}

export type CommandSendFailure =
  | {
      readonly kind: "queued";
      readonly reason: string;
      /**
       * True when safety depends on the host retaining a negotiated replay
       * key. Pure pre-send failures may wait offline without a deadline.
       */
      readonly boundedRetry: boolean;
      /**
       * Re-drive this command on the queue's OWN timer after at least this
       * many milliseconds, or `null` to wait for an external drain.
       *
       * The question is "will anything ever wake this command", NOT whether
       * the transport answered. `null` is right for a queued failure that a
       * reconnect is owed for - a dead transport, a stale host binding -
       * because `retryPending()` fires on the events that resolve those, and a
       * self-timer would only race them.
       *
       * It is wrong wherever the connection the command rides is still up,
       * because then no event is owed at all: a queued command sits in
       * `blockedUntilRetry` and `pump` refuses to look past the FIFO head, so
       * it waits forever and every later write waits behind it. Two different
       * failures land there - a refusal the host ANSWERED over an open control
       * stream (`E_IDEMPOTENCY_CACHE_SATURATED`), and a per-call DIAL that
       * exhausted its transport retries while the durable streams stayed open.
       * Neither moves anything `retryPending()` watches, which is why this
       * field exists rather than a second call to it.
       *
       * A failure may be both self-timing and `boundedRetry`; see
       * `releaseQueuedCommand` for what keeps that pair from outliving the
       * host's dedupe retention.
       */
      readonly retryAfterMs: number | null;
    }
  | { readonly kind: "unknown-outcome"; readonly reason: string }
  | { readonly kind: "rejected"; readonly resolution: CommandResolution };

/**
 * The longest automatic reconnect retry after a keyed attempt becomes
 * ambiguous. The host retains outcomes for twice this interval; after it, the
 * queue surfaces `unknown-outcome` and waits for echo/TTL or an explicit user
 * retry instead of assuming the key is still resident.
 */
export const COMMAND_AUTO_RETRY_WINDOW_MS = 5 * 60 * 1_000;

/**
 * Ceiling for a self-scheduled re-drive.
 *
 * The delay a failure asks for is doubled per attempt so a host that stays
 * refusing is not hammered, and clamped here so a long-lived saturation still
 * clears within a interval a person would call "it recovered on its own"
 * rather than one that reads as a hang.
 */
export const COMMAND_SELF_RETRY_MAX_DELAY_MS = 30 * 1_000;

export interface CommandQueueOptions<TIntent> {
  readonly environment: RuntimeEnvironment;
  readonly idFactory: CommandIdFactory;
  /** One attempt. The queue serializes calls in issue order. */
  readonly send: (
    command: CommandRecord<TIntent>,
  ) => Promise<CommandResolution>;
  readonly classifyFailure: (error: unknown) => CommandSendFailure;
  /** Validates against the current authoritative-plus-overlay projection. */
  readonly accept: (request: CommandEnqueueRequest<TIntent>) => boolean;
  /** Applies the optimistic overlay after the id exists and before send. */
  readonly onEnqueued: (command: CommandRecord<TIntent>) => boolean;
  /** Arms echo/TTL reconciliation after an ambiguous unkeyed delivery. */
  readonly onUnknownOutcome: (command: CommandRecord<TIntent>) => void;
  /** Runs exactly once for each accepted lifecycle transition. */
  readonly onResolved: (command: CommandRecord<TIntent>) => void;
}

/** Concrete minimal FIFO used by the epic write path. */
export function createCommandQueue<TIntent>(
  options: CommandQueueOptions<TIntent>,
): CommandQueue<TIntent> {
  let disposed = false;
  let sendingCommandId: CommandId | null = null;
  const records: CommandRecord<TIntent>[] = [];
  let adoptionPaused = false;
  const adoptedCommandIds = new Set<CommandId>();
  const blockedUntilRetry = new Set<CommandId>();
  const retryDeadlineByCommandId = new Map<CommandId, number>();
  // Self-scheduled re-drives, one per command at most. Held so every path that
  // ends a command's wait - resolve, retry, discard, dispose, an external
  // `retryPending` - can cancel it: a timer that outlives its command would
  // fire into a `pump()` that has nothing to do, and one that outlives the
  // QUEUE would fire after dispose.
  const selfRetryTimers = new Map<CommandId, RuntimeTimer>();
  const listeners = new Set<() => void>();

  function cancelSelfRetry(commandId: CommandId): void {
    selfRetryTimers.get(commandId)?.cancel();
    selfRetryTimers.delete(commandId);
  }

  /**
   * End one queued command's wait: release it for another attempt, or retire it
   * to `unknown-outcome` when its bounded-retry window has already run out.
   *
   * Shared by the external drain and by a self-retry timer, because the
   * deadline is a property of the COMMAND rather than of whichever mechanism
   * woke it. It used to be checked only in `retryPending`, which was sound only
   * while the two sets were disjoint: the sole self-timing failure was
   * `E_IDEMPOTENCY_CACHE_SATURATED`, which is `boundedRetry: false` and
   * therefore never has a deadline to run out. A failure that is BOTH bounded
   * and self-timing - a unary dial that kept failing while the lanes stayed up
   * - would otherwise re-drive itself on its own timer past the host's dedupe
   * retention and execute a second time, which is the exact outcome the
   * deadline exists to prevent.
   *
   * Cancelling the timer on the ordinary arm is the drain's rule and not a
   * no-op there: an external wake supersedes whatever backoff this command was
   * sitting on, and leaving it armed would re-arm the NEXT refusal from a stale
   * attempt count. Reached FROM a timer it is a no-op, since that timer has
   * already removed itself.
   */
  function releaseQueuedCommand(commandId: CommandId): void {
    const retryDeadline = retryDeadlineByCommandId.get(commandId);
    if (
      retryDeadline !== undefined &&
      retryDeadline <= options.environment.clock.now()
    ) {
      retryDeadlineByCommandId.delete(commandId);
      blockedUntilRetry.delete(commandId);
      // A command that just became `unknown-outcome` has no queued retry left
      // to drive. The timer would find the wrong delivery and no-op, but it
      // would stay armed until it fired.
      cancelSelfRetry(commandId);
      const uncertain = replace(commandId, (current) => ({
        ...current,
        delivery: "unknown-outcome",
      }));
      if (uncertain !== null) options.onUnknownOutcome(uncertain);
      return;
    }
    blockedUntilRetry.delete(commandId);
    cancelSelfRetry(commandId);
  }

  /**
   * After a backoff, hand `commandId` back to {@link releaseQueuedCommand} -
   * which re-drives it, or retires it if its replay window has passed - and let
   * the pump take whatever is at the head.
   *
   * Re-checked at fire time rather than trusted: the scheduler contract allows
   * firing late, and by then the command may have been resolved, discarded or
   * already re-driven by a reconnect. LATE is also why the retirement arm has
   * to be on this path and not only on the drain's: a timer that fires past the
   * deadline must not send.
   */
  function scheduleSelfRetry(
    commandId: CommandId,
    baseDelayMs: number,
    attempts: number,
  ): void {
    cancelSelfRetry(commandId);
    // Attempt 1 waits the base delay; each further refusal doubles it. The
    // exponent is clamped as well as the product, so a command that somehow
    // accumulates many attempts cannot overflow into a non-finite delay.
    const growth = 2 ** Math.min(Math.max(attempts - 1, 0), 16);
    const delayMs = Math.min(
      baseDelayMs * growth,
      COMMAND_SELF_RETRY_MAX_DELAY_MS,
    );
    const timer = options.environment.scheduler.schedule(delayMs, () => {
      selfRetryTimers.delete(commandId);
      if (disposed) return;
      const record = records.find((entry) => entry.commandId === commandId);
      if (
        record === undefined ||
        record.state !== "pending" ||
        record.delivery !== "queued"
      ) {
        return;
      }
      releaseQueuedCommand(commandId);
      pump();
    });
    selfRetryTimers.set(commandId, timer);
  }

  function publish(): void {
    for (const listener of [...listeners]) listener();
  }

  function replace(
    commandId: CommandId,
    update: (record: CommandRecord<TIntent>) => CommandRecord<TIntent>,
  ): CommandRecord<TIntent> | null {
    const index = records.findIndex((record) => record.commandId === commandId);
    if (index < 0) return null;
    const next = update(records[index]);
    records[index] = next;
    publish();
    return next;
  }

  /** The record's settled form, written in place, or `null` if it is not accepted. */
  function settle(
    commandId: CommandId,
    resolution: CommandResolution,
  ): CommandRecord<TIntent> | null {
    const index = records.findIndex((record) => record.commandId === commandId);
    if (index < 0) return null;
    const current = records[index];
    const accepted =
      current.state === "pending" ||
      (current.state === "committed" && resolution.kind === "superseded");
    if (!accepted) return null;
    const next: CommandRecord<TIntent> = {
      ...current,
      state: resolution.kind,
      delivery: "settled",
      resolution,
    };
    records[index] = next;
    blockedUntilRetry.delete(commandId);
    retryDeadlineByCommandId.delete(commandId);
    cancelSelfRetry(commandId);
    return next;
  }

  function resolve(commandId: CommandId, resolution: CommandResolution): void {
    resolveAll([{ commandId, resolution }]);
  }

  function resolveAll(
    resolutions: readonly {
      readonly commandId: CommandId;
      readonly resolution: CommandResolution;
    }[],
  ): void {
    const settled = resolutions.flatMap(({ commandId, resolution }) => {
      const next = settle(commandId, resolution);
      return next === null ? [] : [next];
    });
    if (settled.length === 0) return;
    publish();
    for (const next of settled) options.onResolved(next);
    pump();
  }

  function pump(): void {
    if (disposed || adoptionPaused || sendingCommandId !== null) return;
    const command = records.find((record) => record.state === "pending");
    if (
      command === undefined ||
      command.delivery !== "queued" ||
      blockedUntilRetry.has(command.commandId)
    ) {
      return;
    }
    sendingCommandId = command.commandId;
    const sending = replace(command.commandId, (current) => ({
      ...current,
      delivery: "sending",
      attempts: current.attempts + 1,
    }));
    if (sending === null) {
      sendingCommandId = null;
      return;
    }
    void options
      .send(sending)
      .then(
        (resolution) => {
          if (!disposed) resolve(sending.commandId, resolution);
        },
        (error: unknown) => {
          if (disposed) return;
          const failure = options.classifyFailure(error);
          if (failure.kind === "rejected") {
            resolve(sending.commandId, failure.resolution);
            return;
          }
          const uncertain = replace(sending.commandId, (current) => {
            if (current.state !== "pending") return current;
            return {
              ...current,
              delivery:
                failure.kind === "unknown-outcome"
                  ? "unknown-outcome"
                  : "queued",
            };
          });
          if (
            failure.kind === "unknown-outcome" &&
            uncertain?.state === "pending" &&
            uncertain.delivery === "unknown-outcome"
          ) {
            options.onUnknownOutcome(uncertain);
          }
          if (failure.kind === "queued") {
            blockedUntilRetry.add(sending.commandId);
            // Armed BEFORE the deadline bookkeeping below, and independent of
            // it: `boundedRetry` answers "may this wait offline without a
            // safety deadline", which is a different question from "will
            // anything ever wake it".
            if (failure.retryAfterMs !== null) {
              scheduleSelfRetry(
                sending.commandId,
                failure.retryAfterMs,
                sending.attempts,
              );
            }
            // The FIRST ambiguous keyed attempt starts the safety window. Never
            // slide or clear that deadline after another reconnect attempt: a
            // sequence of four-minute failures must not keep the command alive
            // past the host cache's ten-minute retention and eventually execute
            // it again after the dedupe entry expires. A later pure pre-send
            // failure is still part of the same bounded replay episode.
            if (
              failure.boundedRetry &&
              !retryDeadlineByCommandId.has(sending.commandId)
            ) {
              retryDeadlineByCommandId.set(
                sending.commandId,
                options.environment.clock.now() + COMMAND_AUTO_RETRY_WINDOW_MS,
              );
            }
          }
        },
      )
      .finally(() => {
        if (sendingCommandId === sending.commandId) sendingCommandId = null;
        pump();
      });
  }

  return {
    enqueue(request) {
      if (!options.accept(request)) return null;
      const commandId = options.idFactory.next();
      if (adoptedCommandIds.has(commandId)) return null;
      const record: CommandRecord<TIntent> = {
        commandId,
        intent: request.intent,
        state: "pending",
        delivery: "queued",
        issuedAtMs: options.environment.clock.now(),
        attempts: 0,
        expectedEntityVersion: request.expectedEntityVersion,
        resolution: null,
      };
      records.push(record);
      if (!options.onEnqueued(record)) {
        records.pop();
        return null;
      }
      publish();
      pump();
      return record;
    },

    adoptQueuedPrefix(commands): boolean {
      if (
        disposed ||
        records.length !== 0 ||
        adoptedCommandIds.size !== 0 ||
        commands.length === 0
      ) {
        return false;
      }
      const ids = new Set(commands.map((command) => command.commandId));
      if (ids.size !== commands.length) return false;
      adoptionPaused = true;
      for (const command of commands) {
        adoptedCommandIds.add(command.commandId);
        records.push({
          ...command,
          state: "pending",
          delivery: "queued",
          resolution: null,
        });
      }
      publish();
      return true;
    },

    activateAdoptedPrefix(): void {
      if (!adoptionPaused) return;
      adoptionPaused = false;
      pump();
    },

    retryPending(): void {
      for (const record of records) {
        if (record.state === "pending" && record.delivery === "queued") {
          releaseQueuedCommand(record.commandId);
        }
      }
      pump();
    },

    retry(commandId): void {
      replace(commandId, (current) => {
        if (current.state !== "pending") return current;
        return { ...current, delivery: "queued" };
      });
      blockedUntilRetry.delete(commandId);
      retryDeadlineByCommandId.delete(commandId);
      cancelSelfRetry(commandId);
      pump();
    },

    noteMayHaveRun(commandId): void {
      const index = records.findIndex(
        (record) => record.commandId === commandId,
      );
      if (index < 0 || records[index].state !== "pending") return;
      records[index] = { ...records[index], mayHaveRun: true };
    },

    resolve,
    resolveAll,

    discard(commandId): void {
      const index = records.findIndex(
        (record) => record.commandId === commandId,
      );
      if (index < 0 || records[index].state === "pending") return;
      records.splice(index, 1);
      blockedUntilRetry.delete(commandId);
      retryDeadlineByCommandId.delete(commandId);
      cancelSelfRetry(commandId);
      publish();
    },

    list: () => records.slice(),
    pending: () => records.filter((record) => record.state === "pending"),
    unacknowledged: () =>
      records.filter((record) => record.state !== "pending"),

    subscribe(listener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      records.splice(0, records.length);
      adoptedCommandIds.clear();
      blockedUntilRetry.clear();
      retryDeadlineByCommandId.clear();
      for (const timer of selfRetryTimers.values()) timer.cancel();
      selfRetryTimers.clear();
      listeners.clear();
    },
  };
}
