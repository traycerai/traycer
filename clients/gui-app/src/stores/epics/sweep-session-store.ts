import { create } from "zustand";
import type {
  SweepReviewSnapshot,
  SweepSessionOutcome,
} from "@/lib/epics/sweep-consequences";

/**
 * A consequences review that a proof produced for a session, waiting for the
 * dialog to show it.
 */
export interface ParkedSweepReview {
  readonly snapshot: SweepReviewSnapshot;
  readonly outcomes: ReadonlyMap<string, SweepSessionOutcome>;
}

/**
 * What a Sweep session owes across the dialog's lifetime - the part that must
 * NOT live in component state, because the flow never holds the user.
 *
 * The dialog closes as soon as a sweep is agreed to, before the proof settles.
 * The proof continues (it is a plain promise chain, nothing cancels it), and
 * when it lands it needs somewhere to put its answer that outlives the
 * component: `proving` holds the worktrees a session is still checking,
 * `parked` holds a review that needs the person's consent, and `open` says
 * whether a dialog is on screen to receive it - if not, the proof toasts
 * instead. Keyed by the dialog's own session key
 * (`host + Task set`), so a review proven on host A can never paint over a
 * dialog pointed at host B.
 *
 * In-memory only, on purpose: consent is never inferred, so a review that was
 * never confirmed simply disappears with the app.
 */
export interface SweepReviewTarget {
  readonly sessionKey: string;
  readonly hostId: string;
  readonly epicIds: ReadonlyArray<string>;
  readonly taskTitle: string | null;
}

interface SweepSessionState {
  readonly reviewTarget: SweepReviewTarget | null;
  readonly openReview: (target: SweepReviewTarget) => void;
  readonly closeReview: () => void;
  /** The worktree paths each session is checking before it removes them. */
  readonly proving: ReadonlyMap<string, ReadonlySet<string>>;
  readonly parked: ReadonlyMap<string, ParkedSweepReview>;
  readonly open: ReadonlySet<string>;
  readonly beginProving: (
    sessionKey: string,
    worktreePaths: ReadonlySet<string>,
  ) => void;
  readonly endProving: (sessionKey: string) => void;
  readonly park: (sessionKey: string, review: ParkedSweepReview) => void;
  /** Removes and returns the parked review, or `null` when there is none. */
  readonly take: (sessionKey: string) => ParkedSweepReview | null;
  readonly setOpen: (sessionKey: string, open: boolean) => void;
  readonly reset: () => void;
}

function withKey(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  if (set.has(key)) return set;
  const next = new Set(set);
  next.add(key);
  return next;
}

function withoutKey(
  set: ReadonlySet<string>,
  key: string,
): ReadonlySet<string> {
  if (!set.has(key)) return set;
  const next = new Set(set);
  next.delete(key);
  return next;
}

export const useSweepSessionStore = create<SweepSessionState>((set, get) => ({
  reviewTarget: null,
  openReview: (target) => set({ reviewTarget: target }),
  closeReview: () => set({ reviewTarget: null }),
  proving: new Map(),
  parked: new Map(),
  open: new Set(),
  beginProving: (sessionKey, worktreePaths) =>
    set((state) => ({
      proving: new Map(state.proving).set(sessionKey, worktreePaths),
    })),
  endProving: (sessionKey) =>
    set((state) => {
      const proving = new Map(state.proving);
      proving.delete(sessionKey);
      return { proving };
    }),
  park: (sessionKey, review) =>
    set((state) => {
      const parked = new Map(state.parked);
      parked.set(sessionKey, review);
      return { parked };
    }),
  take: (sessionKey) => {
    const review = get().parked.get(sessionKey) ?? null;
    if (review === null) return null;
    set((state) => {
      const parked = new Map(state.parked);
      parked.delete(sessionKey);
      return { parked };
    });
    return review;
  },
  setOpen: (sessionKey, open) =>
    set((state) => ({
      open: open
        ? withKey(state.open, sessionKey)
        : withoutKey(state.open, sessionKey),
    })),
  reset: () =>
    set({
      reviewTarget: null,
      proving: new Map(),
      parked: new Map(),
      open: new Set(),
    }),
}));
