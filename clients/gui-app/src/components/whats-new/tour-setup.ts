import type { ReactNode } from "react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { SetupStep } from "@/components/whats-new/building/scene";

/** The setup of this computer, as the tour's ground floor shows it. */
export interface TourSetup {
  /** What there is to set up, in order. */
  readonly steps: readonly SetupStep[];
  /** A bot for each agent that is on. */
  readonly crew: readonly ChatAppearance[];
  /** How many earlier sessions were found. */
  readonly boxes: number;
  /** Whether the earlier work was left alone so far. */
  readonly nothingBrought: boolean;
  readonly panels: Readonly<Record<SetupStep, ReactNode>>;
  /** A step came into view. */
  readonly onStep: (step: SetupStep) => void;
  /**
   * The person went through all of it, or left from `step`. Both can come
   * again from somebody who rode on and came back.
   */
  readonly onDone: () => void;
  readonly onSkip: (step: "intro" | SetupStep) => void;
}
