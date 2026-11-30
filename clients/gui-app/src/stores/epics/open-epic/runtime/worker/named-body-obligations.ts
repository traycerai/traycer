import type {
  RuntimeScheduler,
  RuntimeTimer,
} from "@traycer-clients/shared/replica-runtime";
import type {
  Admission,
  BodyTarget,
  HoldId,
  ReplayCompletion,
  RuntimeWorkerCallResponse,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  ArtifactBodyGrant,
  ArtifactBodyRetention,
  HotBodyBudget,
  MainThreadBodyDocs,
} from "./artifact-body-lease-bridge";
import type { MainThreadBodyDocStore } from "./main-thread-body-docs";

export type BodyProof = Pick<BodyTarget, "attachment" | "docGuid">;

export interface OwedRendererEdit {
  readonly source: BodyProof;
  readonly sequence: number;
  readonly update: Uint8Array;
}

export interface StagedBodySettlement {
  readonly update: Uint8Array;
  readonly completion: ReplayCompletion;
}

type Materialize = RuntimeWorkerCallResponse<"body/materialize">;

type Frame = {
  readonly source: BodyProof;
  readonly kind: "update" | "awareness";
  readonly bytes: Uint8Array;
};

interface Attempt {
  readonly binding: WriteBinding;
  readonly proof: BodyProof | null;
  readonly cursor: number;
  readonly frames: Frame[];
}

interface PendingSettlement {
  readonly staged: StagedBodySettlement;
  cursor: number;
  sending: boolean;
}

interface Room {
  readonly key: string;
  readonly holders: Set<symbol>;
  readonly edits: Map<number, OwedRendererEdit>;
  readonly acquires: Set<
    (grant: "granted" | "awaiting-seed" | "unavailable") => void
  >;
  desired: BodyProof | null;
  displayed: BodyTarget | null;
  hold: HoldId | null;
  ending: HoldId | null;
  attempt: Attempt | null;
  pending: PendingSettlement | null;
  transferRevision: number | null;
  cursor: number;
  attempted: number;
  rank: number;
  linger: RuntimeTimer | null;
}

type InstallSeed = NonNullable<Materialize["update"]>;

interface Options {
  readonly docs: MainThreadBodyDocs &
    Pick<MainThreadBodyDocStore, "applyRemote">;
  readonly budget: HotBodyBudget;
  readonly scheduler: RuntimeScheduler;
  readonly lingerMs: number;
  readonly maxHotDocs: number;
  readonly beforeMaterialize: () => Promise<void> | null;
  readonly readProof: (key: string) => BodyProof | null;
  readonly materialize: (
    key: string,
    binding: WriteBinding,
    previousHold: HoldId | null,
    sourceGuid: string | null,
  ) => Promise<Materialize>;
  readonly endGrant: (
    key: string,
    binding: WriteBinding,
    hold: HoldId,
    displayed: BodyTarget | null,
  ) => Promise<boolean>;
  readonly send: (input: {
    readonly key: string;
    readonly binding: WriteBinding;
    readonly target: BodyTarget;
    readonly edit: { readonly sequence: number; readonly update: Uint8Array };
    readonly completion: ReplayCompletion | undefined;
  }) => Promise<Admission>;
  readonly install: (input: {
    readonly key: string;
    readonly target: BodyTarget;
    readonly seed: Materialize & { readonly update: InstallSeed };
    readonly remoteUpdates: readonly Uint8Array[];
    readonly edits: readonly OwedRendererEdit[];
    readonly previous: StagedBodySettlement | null;
  }) => StagedBodySettlement | null;
  readonly nextSequence: () => number;
  readonly onDirtyChange: () => void;
  readonly reportFailure: (key: string, error: unknown) => void;
}

function sameProof(left: BodyProof | null, right: BodyProof | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.attachment === right.attachment &&
      left.docGuid === right.docGuid)
  );
}

function hasOwedWork(room: Room): boolean {
  return (
    room.edits.size > 0 ||
    room.pending !== null ||
    room.transferRevision !== null
  );
}

function canEnd(room: Room): boolean {
  return (
    room.holders.size === 0 &&
    room.hold !== null &&
    room.ending === null &&
    room.attempt === null &&
    !hasOwedWork(room)
  );
}

function canEvict(room: Room): boolean {
  return (
    canEnd(room) &&
    room.displayed?.hold === room.hold &&
    sameProof(room.displayed, room.desired)
  );
}

/** Custody and grant lifetime for named bodies, keyed by canonical artifact ID. */
export function createNamedBodyObligations(options: Options) {
  const rooms = new Map<string, Room>();
  let binding: WriteBinding = crypto.randomUUID();
  let appliedDirtyRevision = -1;
  let rank = 0;
  let active = true;
  let attached = true;
  let workerAlive = true;

  function roomIsCurrent(room: Room, expected: WriteBinding): boolean {
    return active && expected === binding && rooms.get(room.key) === room;
  }

  function cancelLinger(room: Room): void {
    room.linger?.cancel();
    room.linger = null;
  }

  function dropDisplay(room: Room): void {
    if (room.displayed === null) return;
    room.displayed = null;
    options.budget.settleCold(room.key, 0);
    options.docs.drop(room.key);
  }

  function removeEmpty(room: Room): void {
    if (
      room.holders.size > 0 ||
      room.hold !== null ||
      room.attempt !== null ||
      room.ending !== null ||
      hasOwedWork(room)
    )
      return;
    cancelLinger(room);
    rooms.delete(room.key);
    dropDisplay(room);
  }

  function endGrant(room: Room): void {
    const hold = room.hold;
    if (!attached || !canEnd(room) || hold === null) return;
    cancelLinger(room);
    const display = canEvict(room) ? room.displayed : null;
    room.ending = hold;
    const expected = binding;
    void options
      .endGrant(room.key, expected, hold, display)
      .then((released) => {
        if (!roomIsCurrent(room, expected) || room.ending !== hold) return;
        room.ending = null;
        if (!released || room.hold !== hold) return;
        room.hold = null;
        // A newer acquire may still be installing. Keep its old display
        // available until that exact acquire decides what to install.
        if (room.holders.size === 0 && room.attempt === null) dropDisplay(room);
        removeEmpty(room);
      })
      .catch((error: unknown) => {
        if (!roomIsCurrent(room, expected) || room.ending !== hold) return;
        room.ending = null;
        options.reportFailure(room.key, error);
      });
  }

  function enforceCap(): void {
    const displayed = [...rooms.values()].filter(
      (room) => room.displayed !== null && room.ending === null,
    );
    let excess = displayed.length - options.maxHotDocs;
    if (excess <= 0) return;
    for (const room of displayed
      .filter(canEvict)
      .sort((a, b) => a.rank - b.rank)) {
      endGrant(room);
      excess -= 1;
      if (excess === 0) return;
    }
  }

  function afterLastHolder(room: Room, retention: ArtifactBodyRetention): void {
    removeEmpty(room);
    if (!canEnd(room)) return;
    if (retention === "immediate" || !canEvict(room)) {
      endGrant(room);
      return;
    }
    if (room.linger !== null) return;
    room.linger = options.scheduler.schedule(options.lingerMs, () => {
      room.linger = null;
      if (canEvict(room)) endGrant(room);
    });
  }

  function proveTransfer(room: Room, receipt: Admission): boolean {
    if (receipt.kind === "refused") return false;
    if (
      receipt.kind === "worker-owned" &&
      receipt.dirtyRevision > appliedDirtyRevision
    ) {
      room.transferRevision = Math.max(
        room.transferRevision ?? -1,
        receipt.dirtyRevision,
      );
    }
    return true;
  }

  function subtractEdits(
    room: Room,
    sequences: readonly number[],
    receipt: Admission,
  ): void {
    if (!proveTransfer(room, receipt)) return;
    for (const sequence of sequences) room.edits.delete(sequence);
  }

  function submitSettlement(room: Room, pending: PendingSettlement): void {
    const { completion, update } = pending.staged;
    const expected = binding;
    pending.sending = true;
    pending.cursor = room.cursor;
    void options
      .send({
        key: room.key,
        binding: expected,
        target: completion.target,
        edit: { sequence: options.nextSequence(), update },
        completion,
      })
      .then(
        (receipt) => finishSettlement(room, pending, expected, receipt),
        (error: unknown) => {
          if (roomIsCurrent(room, expected))
            options.reportFailure(room.key, error);
          finishSettlement(room, pending, expected, { kind: "refused" });
        },
      );
  }

  function finishSettlement(
    room: Room,
    pending: PendingSettlement,
    expected: WriteBinding,
    receipt: Admission,
  ): void {
    if (!roomIsCurrent(room, expected)) return;
    subtractEdits(room, pending.staged.completion.rendererSequences, receipt);
    if (room.pending === pending) {
      pending.sending = false;
      if (receipt.kind !== "refused") room.pending = null;
      else if (room.cursor > pending.cursor) drive(room);
    }
    options.onDirtyChange();
    if (room.holders.size === 0) afterLastHolder(room, "linger");
  }

  function settleAcquires(
    room: Room,
    grant: "granted" | "awaiting-seed" | "unavailable",
  ): void {
    const acquires = [...room.acquires];
    room.acquires.clear();
    for (const resolve of acquires) resolve(grant);
  }

  function applyFrame(room: Room, frame: Frame): void {
    if (frame.kind === "update")
      options.docs.applyRemote(room.key, frame.bytes);
    else options.docs.applyRemoteAwareness(room.key, frame.bytes);
  }

  function releaseOrphan(
    hold: HoldId | undefined,
    attempt: Attempt,
    room: Room,
  ): void {
    if (
      hold === undefined ||
      !active ||
      attempt.binding !== binding ||
      rooms.get(room.key)?.hold === hold
    )
      return;
    void options
      .endGrant(room.key, attempt.binding, hold, null)
      .catch((error: unknown) => {
        if (roomIsCurrent(room, attempt.binding))
          options.reportFailure(room.key, error);
      });
  }

  function installGrant(
    room: Room,
    attempt: Attempt,
    seed: Materialize & { readonly update: Uint8Array },
    target: BodyTarget,
  ): void {
    const previous = room.displayed;
    const frames = attempt.frames.filter((frame) =>
      sameProof(frame.source, target),
    );
    room.displayed = target;
    try {
      const staged = options.install({
        key: room.key,
        target,
        seed,
        remoteUpdates: frames
          .filter((frame) => frame.kind === "update")
          .map((frame) => frame.bytes),
        edits: [...room.edits.values()],
        previous: room.pending?.staged ?? null,
      });
      room.pending =
        staged === null
          ? null
          : { staged, cursor: room.cursor, sending: false };
    } catch (error: unknown) {
      room.displayed = previous;
      options.reportFailure(room.key, error);
      settleAcquires(room, "awaiting-seed");
      return;
    }
    for (const frame of seed.awarenessFrames)
      options.docs.applyRemoteAwareness(room.key, frame);
    for (const frame of frames) {
      if (frame.kind === "awareness") applyFrame(room, frame);
    }
    options.budget.chargeHot(room.key, seed.update.byteLength);
    room.rank = ++rank;
    settleAcquires(room, "granted");
    if (room.pending !== null) submitSettlement(room, room.pending);
    options.onDirtyChange();
    enforceCap();
  }

  function installableTarget(
    room: Room,
    attempt: Attempt,
    seed: Materialize,
  ): BodyTarget | null {
    const { docKey, docGuid, hold, attachment } = seed;
    if (
      docKey !== room.key ||
      docGuid === null ||
      hold === undefined ||
      attachment === undefined
    )
      return null;
    if (room.holders.size === 0 && !hasOwedWork(room)) return null;
    const target = { docGuid, hold, attachment };
    if (sameProof(room.desired, target)) return target;
    if (
      room.desired !== null ||
      attempt.proof !== null ||
      room.cursor !== attempt.cursor
    )
      return null;
    room.desired = target;
    return target;
  }

  function finishMaterialize(
    room: Room,
    attempt: Attempt,
    seed: Materialize | null,
  ): void {
    if (!roomIsCurrent(room, attempt.binding) || room.attempt !== attempt) {
      releaseOrphan(seed?.hold, attempt, room);
      return;
    }
    room.attempt = null;
    if (seed?.hold !== undefined) {
      room.hold = seed.hold;
      room.ending = null;
    }
    const target =
      seed === null ? null : installableTarget(room, attempt, seed);
    if (seed !== null && seed.update !== null && target !== null) {
      installGrant(room, attempt, { ...seed, update: seed.update }, target);
    } else if (room.hold !== null) {
      settleAcquires(room, "awaiting-seed");
    } else if (!hasOwedWork(room) && room.cursor === attempt.cursor) {
      settleAcquires(room, "unavailable");
    }
    if (room.cursor > attempt.cursor) drive(room);
    if (room.holders.size === 0) afterLastHolder(room, "immediate");
  }

  function drive(room: Room): void {
    if (
      !attached ||
      room.attempt !== null ||
      room.cursor === room.attempted ||
      (room.holders.size === 0 && !hasOwedWork(room))
    )
      return;
    const installed = room.displayed;
    const pending = room.pending;
    if (
      installed !== null &&
      sameProof(installed, room.desired) &&
      installed.hold === room.hold &&
      room.ending === null
    ) {
      if (
        pending !== null &&
        pending.staged.completion.target.hold === installed.hold
      ) {
        if (!pending.sending) submitSettlement(room, pending);
        return;
      }
      if (room.edits.size === 0) return;
    }
    const attempt: Attempt = {
      binding,
      proof: room.desired,
      cursor: room.cursor,
      frames: [],
    };
    room.attempt = attempt;
    room.attempted = attempt.cursor;
    const request = () => {
      if (!roomIsCurrent(room, attempt.binding) || room.attempt !== attempt)
        return null;
      return options.materialize(
        room.key,
        attempt.binding,
        room.hold,
        installed?.docGuid ?? null,
      );
    };
    const barrier = options.beforeMaterialize();
    void (
      barrier === null ? Promise.resolve(request()) : barrier.then(request)
    ).then(
      (seed) => finishMaterialize(room, attempt, seed),
      (error: unknown) => {
        if (roomIsCurrent(room, attempt.binding))
          options.reportFailure(room.key, error);
        finishMaterialize(room, attempt, null);
      },
    );
  }

  function advance(room: Room, proof: BodyProof | null): void {
    const previous = room.desired;
    if (sameProof(previous, proof)) return;
    room.desired = proof;
    room.cursor += 1;
    const pendingProof = room.attempt?.proof ?? previous;
    if (pendingProof !== null && !sameProof(pendingProof, proof))
      room.attempt = null;
    if (proof !== null) drive(room);
  }

  async function acquire(
    key: string,
    retention: ArtifactBodyRetention,
    onRelease: (release: () => void) => void,
  ): Promise<ArtifactBodyGrant> {
    if (!active || !attached)
      return { kind: "unavailable", reason: "body binding ended" };
    let room = rooms.get(key);
    if (room === undefined) {
      room = {
        key,
        holders: new Set(),
        edits: new Map(),
        acquires: new Set(),
        desired: options.readProof(key),
        displayed: null,
        hold: null,
        ending: null,
        attempt: null,
        pending: null,
        transferRevision: null,
        cursor: 0,
        attempted: -1,
        rank: ++rank,
        linger: null,
      };
      rooms.set(key, room);
    }
    const held = room;
    const holder = Symbol();
    let resolveGrant:
      | ((grant: "granted" | "awaiting-seed" | "unavailable") => void)
      | null = null;
    held.holders.add(holder);
    held.rank = ++rank;
    cancelLinger(held);
    const release = () => {
      if (!held.holders.delete(holder)) return;
      if (resolveGrant !== null && held.acquires.delete(resolveGrant))
        resolveGrant("unavailable");
      if (held.holders.size === 0 && rooms.get(key) === held)
        afterLastHolder(held, retention);
    };
    onRelease(release);
    if (
      held.displayed !== null &&
      held.displayed.hold === held.hold &&
      held.ending === null &&
      sameProof(held.displayed, held.desired)
    ) {
      return { kind: "granted", docKey: key, release };
    }
    if (held.attempt === null && (held.hold === null || held.ending !== null))
      held.cursor += 1;
    if (held.cursor === held.attempted && held.attempt === null) {
      return { kind: "awaiting-seed", docKey: key, release };
    }
    const granted = await new Promise<
      "granted" | "awaiting-seed" | "unavailable"
    >((resolve) => {
      resolveGrant = resolve;
      held.acquires.add(resolve);
      drive(held);
    });
    if (granted !== "unavailable")
      return { kind: granted, docKey: key, release };
    release();
    return { kind: "unavailable", reason: "body unavailable" };
  }

  function sendEdit(key: string, edit: OwedRendererEdit): boolean {
    const room = rooms.get(key);
    if (
      room === undefined ||
      room.displayed === null ||
      !sameProof(room.displayed, edit.source) ||
      !active
    )
      return false;
    const target = room.displayed;
    const expected = binding;
    room.edits.set(edit.sequence, edit);
    options.onDirtyChange();
    if (!workerAlive || !roomIsCurrent(room, expected)) return true;
    void options
      .send({ key, binding: expected, target, edit, completion: undefined })
      .then(
        (receipt) => {
          if (!roomIsCurrent(room, expected) || !room.edits.has(edit.sequence))
            return;
          subtractEdits(room, [edit.sequence], receipt);
          options.onDirtyChange();
        },
        (error: unknown) => {
          if (roomIsCurrent(room, expected))
            options.reportFailure(room.key, error);
        },
      );
    return true;
  }

  return {
    acquire,
    sendEdit,
    binding: () => binding,
    displayed: (key: string) => rooms.get(key)?.displayed ?? null,
    target(key: string): BodyTarget | null {
      const room = rooms.get(key);
      if (
        room === undefined ||
        room.displayed === null ||
        room.displayed.hold !== room.hold
      )
        return null;
      return sameProof(room.displayed, room.desired) ? room.displayed : null;
    },
    hasUsableDisplay(key: string): boolean {
      const room = rooms.get(key);
      return (
        room?.displayed !== null &&
        room?.displayed !== undefined &&
        room.displayed.hold === room.hold &&
        sameProof(room.displayed, room.desired)
      );
    },
    isReconnecting(key: string): boolean {
      const room = rooms.get(key);
      return (
        room !== undefined &&
        room.displayed !== null &&
        (!sameProof(room.displayed, room.desired) ||
          room.hold !== room.displayed.hold)
      );
    },
    hasOwedWork(): boolean {
      for (const room of rooms.values()) {
        if (hasOwedWork(room)) return true;
      }
      return false;
    },
    hasUnadmittedWork(
      inScope: ((key: string) => boolean) | undefined,
    ): boolean {
      for (const room of rooms.values()) {
        if (
          (inScope === undefined || inScope(room.key)) &&
          (room.edits.size > 0 || room.pending !== null)
        )
          return true;
      }
      return false;
    },
    detach(): void {
      attached = false;
      for (const room of rooms.values()) {
        cancelLinger(room);
        room.attempt = null;
        settleAcquires(room, "unavailable");
      }
    },
    updateProofs(): void {
      for (const room of rooms.values())
        advance(room, options.readProof(room.key));
    },
    retry(key: string): void {
      const room = rooms.get(key);
      if (room === undefined) return;
      room.cursor += 1;
      drive(room);
    },
    receive(key: string, frame: Frame): void {
      const room = rooms.get(key);
      if (room === undefined) return;
      if (sameProof(room.displayed, frame.source)) {
        applyFrame(room, frame);
      }
      if (room.attempt !== null) {
        room.attempt.frames.push(frame);
      }
    },
    noteDirtyRevision(revision: number, dirty: boolean): void {
      appliedDirtyRevision = revision;
      for (const room of rooms.values()) {
        if (
          room.transferRevision !== null &&
          room.transferRevision <= revision
        ) {
          room.transferRevision = null;
        }
        if (!dirty && room.holders.size === 0 && canEnd(room)) endGrant(room);
      }
    },
    workerLost(): void {
      attached = false;
      workerAlive = false;
      for (const room of rooms.values()) {
        cancelLinger(room);
        room.attempt = null;
        room.hold = null;
        room.ending = null;
        room.desired = null;
        settleAcquires(room, "unavailable");
      }
      options.onDirtyChange();
    },
    discard(
      terminal: boolean,
      fence:
        | ((scope: {
            previousBinding: WriteBinding;
            nextBinding: WriteBinding;
          }) => void)
        | undefined,
    ): void {
      const previousBinding = binding;
      binding = crypto.randomUUID();
      active = !terminal;
      fence?.({ previousBinding, nextBinding: binding });
      for (const room of rooms.values()) {
        cancelLinger(room);
        room.edits.clear();
        room.pending = null;
        room.transferRevision = null;
        room.hold = null;
        room.ending = null;
        room.attempt = null;
        room.desired = null;
        room.cursor += 1;
        settleAcquires(room, terminal ? "unavailable" : "awaiting-seed");
        dropDisplay(room);
        if (terminal || room.holders.size === 0) rooms.delete(room.key);
      }
      options.onDirtyChange();
    },
  };
}
