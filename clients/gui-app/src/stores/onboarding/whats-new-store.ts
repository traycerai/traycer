import { create } from "zustand";
import { startWhatsNewAgain } from "@/stores/onboarding/whats-new-progress-store";

/**
 * Where the What's new tour stands in this window.
 *
 * - `undecided`: the window has shown nothing but sign-in, the setup or a
 *   blank page, so the tour may still come first.
 * - `claiming`: this device may show the tour, and the window is finding out
 *   whether another window of the install already does.
 * - `launch`: the tour has the window, before the app is drawn.
 * - `over-app`: the person opened it again. The app stays mounted under it.
 * - `closed`: the app is on screen, and only the person opens the tour now.
 */
export type WhatsNewPhase =
  | "undecided"
  | "claiming"
  | "launch"
  | "over-app"
  | "closed";

interface WhatsNewState {
  readonly phase: WhatsNewPhase;
  /** The account the tour is claimed or open for. */
  readonly userId: string | null;
  /**
   * Whether the tour itself is mounted. A tour asked for during the setup is
   * `over-app` and not drawn.
   */
  readonly drawn: boolean;
  readonly setDrawn: (drawn: boolean) => void;
  /** Whether the window still waits, and so may claim the tour. */
  readonly beginClaim: (userId: string) => boolean;
  /**
   * The claim was won. Does nothing once the app was shown, or another
   * account took the window.
   */
  readonly openAtLaunch: (userId: string) => void;
  /** The person asked for the tour. */
  readonly openAgain: (userId: string | null) => void;
  readonly close: () => void;
  /** Takes the tour away from an account that is no longer `userId`. */
  readonly keepFor: (userId: string | null) => void;
}

export const useWhatsNewStore = create<WhatsNewState>((set, get) => ({
  phase: "undecided",
  userId: null,
  drawn: false,
  setDrawn: (drawn) => set({ drawn }),
  beginClaim: (userId) => {
    if (get().phase !== "undecided") return false;
    set({ phase: "claiming", userId });
    return true;
  },
  openAtLaunch: (userId) => {
    const claimed = get();
    if (claimed.phase === "claiming" && claimed.userId === userId) {
      set({ phase: "launch" });
    }
  },
  openAgain: (userId) => {
    if (get().phase !== "closed") return;
    startWhatsNewAgain(userId);
    set({ phase: "over-app", userId });
  },
  close: () => set({ phase: "closed" }),
  keepFor: (userId) => {
    const open = get();
    if (open.userId === userId) return;
    const over = open.phase === "over-app" || open.phase === "closed";
    set({ phase: over ? "closed" : "undecided", userId: null });
  },
}));
