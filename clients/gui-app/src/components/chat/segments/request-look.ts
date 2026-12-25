import {
  Check,
  KeyRound,
  Minus,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { ChatRequestOutcome } from "@traycer/protocol/persistence/epic/content-blocks";

/** The small icon's colour: the only colour a settled line carries. */
export type OutcomeTone = "success" | "destructive" | "warning" | "muted";

/** How a settled request's line reads: its verdict and its icon. */
export interface OutcomeLook {
  readonly verdict: string;
  readonly icon: LucideIcon;
  readonly tone: OutcomeTone;
}

const ALLOWED = { icon: Check, tone: "success" } as const;
/** Every kind's skip reads the same. */
const SKIPPED = { verdict: "Skipped", icon: Minus, tone: "muted" } as const;

const OUTCOME_LOOK: Record<ChatRequestOutcome, OutcomeLook> = {
  answered: { verdict: "You answered", icon: Check, tone: "success" },
  answeredInChat: { verdict: "Answered in chat", icon: Check, tone: "success" },
  skipped: SKIPPED,
  allowedOnce: { ...ALLOWED, verdict: "Allowed once" },
  allowedInChat: { ...ALLOWED, verdict: "Allowed in this chat" },
  allowedAlways: { ...ALLOWED, verdict: "Always allowed" },
  autoAllowed: { ...ALLOWED, verdict: "Auto-allowed" },
  denied: { verdict: "Denied", icon: X, tone: "destructive" },
  provided: { verdict: "Saved", icon: KeyRound, tone: "success" },
  declined: SKIPPED,
  withdrawn: { verdict: "Taken back", icon: Undo2, tone: "muted" },
  unknown: { verdict: "Closed", icon: Minus, tone: "muted" },
};

/** Every request kind's verdicts, one table: no two kinds share an outcome but `withdrawn`. */
export function outcomeLook(outcome: ChatRequestOutcome): OutcomeLook {
  return OUTCOME_LOOK[outcome];
}

/** A footer action: 44px tall on a narrow column, where it is tapped. */
export const REQUEST_TARGET = "@max-md:min-h-11 @max-md:flex-1";
/**
 * The far-end action of a footer: pushed to the end, 44px on a narrow column,
 * and only as wide as its label there, so it never reads as a second primary.
 */
export const REQUEST_END_TARGET =
  "ml-auto @max-md:min-h-11 @max-md:flex-none @max-md:px-4";
/** A proposal's action: as wide as its label, 44px tall on a narrow column. */
export const REQUEST_PROPOSAL_TARGET = "@max-md:min-h-11";
/** The primary action: first, and the whole row on a narrow column. */
export const REQUEST_PRIMARY_TARGET = "@max-md:min-h-11 @max-md:basis-full";
