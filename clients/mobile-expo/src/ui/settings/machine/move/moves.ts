import { useEffect, useSyncExternalStore } from "react";
import { AppState, type NativeEventSubscription } from "react-native";
import type { SavedMove } from "@/stores/settings/settings-environment-pick-store";
import { readOnePlanMoveVerdict } from "@traycer-clients/shared/environment/one-plan-move";
import { moveDirectionSchema } from "@traycer/protocol/environment/move-plan";
import type { ComputerClient } from "../../../../client";
import { readItem, removeItem, writeItem } from "../../../../native/storage";
import type { AccountReads } from "../../accountReads";
import { rpc } from "../../controls";
import { fleetOf, type Fleet } from "../fleet";
import { liveOf } from "../hosts/live";
import {
  mayHaveLanded,
  placementVerdict,
  settledPlacement,
  type MoveTarget,
} from "./reference/progress";
import type { ComputerSide } from "./reference/routes";

const CHECK_MS = 5_000;
const PENDING = "settings.move.pending.";

/** A move sent to a computer whose answer has not said how it ended. */
export interface PendingMove {
  readonly move: SavedMove;
  readonly target: MoveTarget;
  /** The send is still waiting, so nothing else asks about it yet. */
  readonly executing: boolean;
  /** The environment picked in Settings when this move was sent. */
  readonly picked: string | null;
  /** Runs once the computer is back on its own settings. */
  readonly onLocal: (() => void) | null;
}

export interface MovesState {
  /** The running confirm of each computer. */
  readonly sending: ReadonlyMap<string, number>;
  readonly pending: readonly PendingMove[];
  /** What came of each computer's last send. */
  readonly ended: ReadonlyMap<string, MoveEnd>;
}

export interface MoveEnd {
  readonly acceptanceId: string;
  /** A committed move still has the computer's own changes to make. */
  readonly result: "landed" | "dropped" | { readonly committed: number };
}

const NOTHING: MovesState = {
  sending: new Map(),
  pending: [],
  ended: new Map(),
};

export function activeMove(
  state: MovesState,
  hostId: string,
): PendingMove | null {
  return state.pending.find(({ move }) => move.hostId === hostId) ?? null;
}

export function hasActiveMove(state: MovesState, hostId: string): boolean {
  return state.sending.has(hostId) || activeMove(state, hostId) !== null;
}

/** Shows the environment a moved computer is now on. */
export function followComputer(
  fleet: Fleet,
  hostId: string,
  kind: ComputerSide,
  environmentId: string | null,
) {
  const next =
    kind === "local"
      ? hostId
      : kind === "team"
        ? environmentId
        : (fleet.environments
            .getSnapshot()
            .data?.find((row) => row.kind === "personal")?.environmentId ??
          environmentId);
  if (next !== null) fleet.picked.set(next);
}

/** Reads again everything that says where a computer's settings are kept. */
export async function refreshAfterMove(
  fleet: Fleet,
  hostId: string,
): Promise<void> {
  const held = fleet.connections.getSnapshot().get(hostId);
  const live =
    held?.phase === "ready" && !held.remote.signal.aborted
      ? liveOf(held.remote)
      : null;
  await Promise.all([
    live?.placement.reread(),
    live?.binding.reread(),
    fleet.own.reread(),
    fleet.hosts.reread(),
    fleet.environments.reread(),
  ]);
  const environments = fleet.environments.getSnapshot().data ?? [];
  await Promise.all(
    environments
      .flatMap(({ environmentId }) => [
        fleet.summaries.of(environmentId),
        fleet.overrides.of(environmentId),
      ])
      .filter((cell) => cell.getSnapshot().at !== null)
      .map((cell) => cell.reread()),
  );
  await fleet.placements.reread();
}

/**
 * One account's moves. They outlive the sheet that started them and the
 * connection they were sent on, so a move whose answer was lost is still
 * followed to its end.
 */
class AccountMoves {
  private state: MovesState;
  private readonly listeners = new Set<() => void>();
  private link: {
    readonly fleet: Fleet;
    readonly account: AccountReads;
  } | null = null;
  private attempts = 0;
  /** Verdicts that no later read can change, by acceptance. */
  private readonly verdicts = new Map<string, "closed" | "committed">();
  private checking = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private app: NativeEventSubscription | null = null;

  constructor(private readonly userId: string) {
    this.state = {
      ...NOTHING,
      pending: savedMoves(readItem(PENDING + userId)),
    };
  }

  readonly getSnapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Uses the newest connection's reads. */
  attach(fleet: Fleet, account: AccountReads) {
    if (this.link?.fleet === fleet) return;
    const known = this.link?.account === account;
    this.link = { fleet, account };
    if (!known)
      account.signal.addEventListener("abort", () => {
        if (this.link?.account === account) this.signedOut();
      });
    void this.check();
  }

  /** The attempt's number, or null while this computer has one already. */
  begin(hostId: string): number | null {
    if (hasActiveMove(this.state, hostId)) return null;
    const attempt = ++this.attempts;
    this.emit({ sending: new Map(this.state.sending).set(hostId, attempt) });
    return attempt;
  }

  owns(hostId: string, attempt: number): boolean {
    return this.state.sending.get(hostId) === attempt;
  }

  finish(hostId: string, attempt: number) {
    if (!this.owns(hostId, attempt)) return;
    const sending = new Map(this.state.sending);
    sending.delete(hostId);
    this.emit({ sending });
  }

  /** Keeps `pending`, and follows it unless its send is still waiting. */
  wait(pending: PendingMove) {
    this.keep([...this.others(pending.move.hostId), pending]);
    if (!pending.executing) void this.check();
  }

  forget(hostId: string) {
    if (activeMove(this.state, hostId) !== null) this.keep(this.others(hostId));
  }

  /** Tells an open progress view how the move it shows ended. */
  end(hostId: string, end: MoveEnd) {
    this.emit({ ended: new Map(this.state.ended).set(hostId, end) });
  }

  private others(hostId: string) {
    return this.state.pending.filter(({ move }) => move.hostId !== hostId);
  }

  private keep(pending: readonly PendingMove[]) {
    if (pending.length === 0) removeItem(PENDING + this.userId);
    else
      writeItem(
        PENDING + this.userId,
        JSON.stringify(
          pending.map(({ move, target }) => ({
            ...move,
            label: target.destinationLabel,
            count: target.movedCount,
          })),
        ),
      );
    this.emit({ pending });
  }

  private emit(change: Partial<MovesState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private signedOut() {
    this.link = null;
    this.verdicts.clear();
    removeItem(PENDING + this.userId);
    this.emit({ pending: [], sending: new Map(), ended: new Map() });
    this.schedule();
  }

  private waiting() {
    return this.state.pending.filter(({ executing }) => !executing);
  }

  private async check() {
    if (this.checking) return;
    this.checking = true;
    try {
      await Promise.all(
        this.waiting().map((pending) =>
          this.follow(pending).catch(() => undefined),
        ),
      );
    } finally {
      this.checking = false;
      this.schedule();
    }
  }

  private schedule() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.link === null || this.waiting().length === 0) {
      this.app?.remove();
      this.app = null;
      return;
    }
    this.app ??= AppState.addEventListener("change", (next) => {
      if (next === "active") void this.check();
    });
    if (AppState.currentState === "active")
      this.timer = setTimeout(() => void this.check(), CHECK_MS);
  }

  private async verdictOf(account: AccountReads, move: SavedMove) {
    const held = this.verdicts.get(move.acceptanceId);
    if (held !== undefined) return held;
    const { kind } = await readOnePlanMoveVerdict(account.cloud, move);
    if (kind !== "waiting") this.verdicts.set(move.acceptanceId, kind);
    return kind;
  }

  private async follow(pending: PendingMove) {
    if (this.link === null) return;
    const { fleet, account } = this.link;
    const { move } = pending;
    const verdict = await this.verdictOf(account, move).catch(() => null);
    if (verdict === "closed") return this.settle(pending, false);
    const row = (await fleet.hosts.value()).find(
      ({ hostId }) => hostId === move.hostId,
    );
    if (row?.status.connectivity !== "connectable") {
      await fleet.hosts.refresh();
      return;
    }
    const remote = await fleet.connections.open(move.hostId);
    if (remote.unaryVersion("environment.status") === null) return;
    const status = await rpc(remote, "environment.status", {});
    const actual = settledPlacement(status);
    if (actual === null) return;
    const generation = status.sharingGeneration;
    if (
      generation !== null &&
      generation >= move.commitGeneration &&
      actual !== move.destinationKind
    )
      return this.settle(pending, false);
    if (!mayHaveLanded(move, actual, generation)) return;
    if (actual !== "local") {
      const binding = await rpc(remote, "environment.host.read", {});
      const placed = placementVerdict(move, generation, binding);
      if (placed === "displaced") return this.settle(pending, false);
      if (placed === "waiting") return;
    }
    if (verdict === "committed") this.settle(pending, true);
  }

  private settle(pending: PendingMove, landed: boolean) {
    const { move } = pending;
    if (this.link === null || !this.state.pending.includes(pending)) return;
    const { fleet } = this.link;
    this.verdicts.delete(move.acceptanceId);
    this.keep(this.others(move.hostId));
    this.end(move.hostId, {
      acceptanceId: move.acceptanceId,
      result: landed ? "landed" : "dropped",
    });
    void refreshAfterMove(fleet, move.hostId);
    if (!landed) return;
    if (move.destinationKind === "local") pending.onLocal?.();
    if (fleet.picked.get() === pending.picked)
      followComputer(
        fleet,
        move.hostId,
        move.destinationKind,
        move.targetEnvironmentId,
      );
  }
}

export type { AccountMoves };

function savedMoves(raw: string | null): readonly PendingMove[] {
  const value = parsed(raw);
  return Array.isArray(value) ? value.flatMap(savedMove) : [];
}

function parsed(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

const SIDES = ["local", "personal", "team"] as const;

function savedMove(value: unknown): readonly PendingMove[] {
  if (typeof value !== "object" || value === null) return [];
  const field = (name: string): unknown => Reflect.get(value, name);
  const hostId = text(field("hostId"));
  const hostName = field("hostName");
  const acceptanceId = text(field("acceptanceId"));
  const direction = moveDirectionSchema.safeParse(field("direction"));
  const commitGeneration = field("commitGeneration");
  const destinationKind = SIDES.find(
    (side) => side === field("destinationKind"),
  );
  const sourceEnvironmentId = text(field("sourceEnvironmentId"));
  const targetEnvironmentId = text(field("targetEnvironmentId"));
  const label = text(field("label"));
  const count = field("count");
  if (
    hostId === null ||
    typeof hostName !== "string" ||
    acceptanceId === null ||
    !direction.success ||
    typeof commitGeneration !== "number" ||
    !Number.isSafeInteger(commitGeneration) ||
    commitGeneration < 1 ||
    destinationKind === undefined ||
    label === null ||
    direction.data.startsWith("local_to_") !== (sourceEnvironmentId === null) ||
    !direction.data.endsWith(`_to_${destinationKind}`) ||
    (destinationKind === "team" && targetEnvironmentId === null)
  )
    return [];
  return [
    {
      move: {
        hostId,
        hostName,
        acceptanceId,
        direction: direction.data,
        sourceEnvironmentId,
        targetEnvironmentId,
        commitGeneration,
        destinationKind,
      },
      target: {
        hostId,
        hostName,
        destinationKind,
        destinationLabel: label,
        targetEnvironmentId,
        commit: { acceptanceId, generation: commitGeneration, known: false },
        movedCount: typeof count === "number" ? count : null,
      },
      executing: false,
      picked: null,
      onLocal: null,
    },
  ];
}

const accounts = new Map<string, AccountMoves>();

/** Null in the sample, which has no account. */
export function movesOf(computer: ComputerClient): AccountMoves | null {
  const { account, accountReads } = computer;
  if (account === null || accountReads === undefined) return null;
  const held = accounts.get(account.userId);
  if (held !== undefined) return held;
  const moves = new AccountMoves(account.userId);
  accounts.set(account.userId, moves);
  return moves;
}

const quiet = () => () => undefined;
const nothing = () => NOTHING;

export function useMoves(computer: ComputerClient): {
  readonly moves: AccountMoves | null;
  readonly state: MovesState;
} {
  const moves = movesOf(computer);
  const { accountReads } = computer;
  useEffect(() => {
    if (accountReads !== undefined)
      moves?.attach(fleetOf(computer), accountReads);
  }, [moves, computer, accountReads]);
  return {
    moves,
    state: useSyncExternalStore(
      moves?.subscribe ?? quiet,
      moves?.getSnapshot ?? nothing,
    ),
  };
}
