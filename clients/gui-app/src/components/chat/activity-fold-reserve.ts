import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { deriveActivityGroupRenderId } from "./chat-collapsible-key";

type Rows = readonly TranscriptListRow[];
type Index = ReadonlyMap<string, number>;
type Size = (key: string) => number | undefined;

export interface FoldExit {
  controller?: AbortController;
  /** The rows the timeline had before this exit, whose height is paid. */
  paid?: Index;
  /** Called once the measured open split is in place, or on cancellation. */
  reveal?: () => void;
  row: string;
  group: string;
  open: number;
  grid: HTMLElement | null;
}

export function glideTarget(from: number, end: number, remaining: number) {
  const distance = Math.max(0, end - from) * remaining ** 3;
  return distance <= 1.5 ? end : end - distance;
}

// Shares the list's size batch. Positions, estimates and sizes before the
// exiting row never enter this calculation.
export class ActivityReserve {
  private readonly tail = new Map<string, { size?: number; spent: boolean }>();
  private readonly windows = new Map<
    string,
    { start: number; exits: Map<string, FoldExit>; closed: number }
  >();
  private opened = false;
  private prefixKey: string | undefined;
  /** Only the open window and its message gate presentation. */
  get awaitingArrival() {
    const message = this.tail.get(this.steer);
    return !!message && (!this.opened || message.size === undefined);
  }

  readonly prior: number;
  remaining: number;
  /** Measured growth after the steer. Spent space never comes back. */
  spent = 0;
  /** Estimated height of rows that are not measured yet. */
  provisional = 0;
  /** Only the estimates below the last measured item reduce the follow target. */
  unmeasuredSuffix = 0;
  lost = false;
  anchor: string | undefined;

  constructor(
    readonly exit: FoldExit,
    readonly steer: string,
    readonly carried: boolean,
    {
      prior,
      previous,
    }: { prior: number; previous: ActivityReserve | undefined },
  ) {
    this.prior = this.remaining = prior;
    // Only the loss still to come transfers. Prior pixels were already
    // credited, possibly spent, or partly released.
    previous?.windows.forEach((window, key) => {
      const exits = new Map<string, FoldExit>();
      for (const [id, group] of window.exits) {
        const open = group.grid?.offsetHeight ?? 0;
        if (open) exits.set(id, { ...group, open });
      }
      if (exits.size)
        this.windows.set(key, {
          start: window.start - window.closed,
          exits,
          closed: 0,
        });
    });
  }

  measure(rows: Rows, index: Index, size: Size, estimate: Size) {
    const { row, grid } = this.exit;
    const before = index.get(row) ?? -1;
    const at = index.get(this.steer) ?? -1;
    if (!this.valid(rows[before], rows[at]) || before >= at) this.lost = true;
    this.prune(rows, index, at);
    const tail = this.tailStart(rows, index, before, at);
    const growth = this.growth(rows, tail, size, estimate);
    this.anchor = undefined;
    if (this.lost) return this.remaining;
    this.spent += Math.max(0, growth);
    const height = size(row);
    // The first size may still describe the closed, recycled shell.
    if (!this.opened) {
      const box = grid?.closest<HTMLElement>("[data-row-key]");
      if (
        height === undefined ||
        (this.carried && box && Math.abs(box.offsetHeight - height) > 1)
      ) {
        return this.remaining;
      }
      const current = this.windows.get(row) ?? {
        start: height,
        exits: new Map<string, FoldExit>(),
        closed: 0,
      };
      current.exits.set(this.exit.group, this.exit);
      this.windows.set(row, current);
      this.opened = true;
    }

    return this.creditWindows(rows, index, size);
  }

  // If both keys disappear, the preceding key still separates replacement
  // shells from unloaded history, even when a prepend shifts its index.
  private tailStart(rows: Rows, index: Index, before: number, at: number) {
    if (before >= 0) this.prefixKey = rows[before - 1]?.key;
    if (at >= 0) return at;
    if (before >= 0) return before + 1;
    // With no surviving boundary there is no proof of which rows are new.
    return this.prefixKey === undefined
      ? 0
      : (index.get(this.prefixKey) ?? -1) + 1;
  }

  private creditWindows(rows: Rows, index: Index, size: Size) {
    let closed = 0;
    let earliest = Infinity;
    for (const [key, window] of this.windows) {
      const i = index.get(key);
      const measured = size(key);
      if (
        i === undefined ||
        rows[i].kind !== "hydrated" ||
        measured === undefined
      ) {
        this.lost = true;
        return this.remaining;
      }
      let loss = 0;
      for (const group of window.exits.values()) {
        loss += Math.max(0, group.open - (group.grid?.offsetHeight ?? 0));
      }
      // Only the measured part of an exit can be held. Text in the same
      // physical item may shrink or grow while the window closes.
      window.closed = Math.max(0, Math.min(loss, window.start - measured));
      closed += window.closed;
      if (i < earliest) {
        earliest = i;
        this.anchor = key;
      }
    }
    this.remaining = Math.max(0, this.prior + closed - this.spent);
    return this.remaining;
  }

  private valid(
    assistant: TranscriptListRow | undefined,
    message: TranscriptListRow | undefined,
  ) {
    return (
      assistant?.kind === "hydrated" &&
      message?.kind === "hydrated" &&
      message.model.steeredAfterRowId === assistant.model.id &&
      assistant.model.segments.some(
        (s) => deriveActivityGroupRenderId(s.id) === this.exit.group,
      )
    );
  }

  private prune(rows: Rows, index: Index, at: number) {
    for (const [key, entry] of this.tail) {
      const i = index.get(key);
      if (i === undefined || i < at || rows[i].kind !== "hydrated") {
        if (entry.spent) this.lost = true;
        this.tail.delete(key);
      }
    }
  }

  // The timeline can commit a key before the virtual row starts its exit.
  // An unmeasured command has not yet been paid.
  private alreadyPaid(
    key: string,
    height: number | undefined,
    segments: number,
  ) {
    if (key === this.steer) return true;
    if (this.opened) return false;
    if (!segments) return true;
    return !this.carried && height !== undefined && this.exit.paid?.has(key);
  }

  private addEstimate(height: number | undefined) {
    this.provisional += height ?? 0;
    this.unmeasuredSuffix += height ?? 0;
  }

  private growth(rows: Rows, at: number, size: Size, estimate: Size) {
    this.provisional = this.unmeasuredSuffix = 0;
    let growth = 0;
    for (let i = at; i < rows.length; i++) {
      const item = rows[i];
      // A measured shell can disappear just as an estimated height can.
      // Neither proves payment or clearance for a detached reader.
      if (item.kind === "placeholder") {
        this.addEstimate(estimate(item.key));
        continue;
      }
      if (item.kind !== "hydrated") continue;
      const key = item.key;
      const height = size(key);
      let entry = this.tail.get(key);
      if (!entry) {
        const paid = this.alreadyPaid(key, height, item.model.segments.length);
        entry = paid ? { spent: false } : { size: 0, spent: false };
        this.tail.set(key, entry);
      }
      if (height === undefined) {
        this.addEstimate(estimate(key));
        continue;
      }
      this.unmeasuredSuffix = 0;
      const change = height - (entry.size ?? height);
      if (change > 0) entry.spent = true;
      growth += change;
      entry.size = height;
    }
    return growth;
  }
}
