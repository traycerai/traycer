import {
  Check,
  KeyRound,
  Minus,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import type {
  ChatRequestOutcome,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";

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

/** What a permission's verdict says before the name of who gave it. */
const VERDICT_BY: Partial<Record<ChatRequestOutcome, string>> = {
  allowedOnce: "Allowed by",
  allowedInChat: "Allowed in this chat by",
  allowedAlways: "Always allowed by",
  denied: "Denied by",
};

/** How a settled permission reads, with who answered where the record names them. */
export function permissionLook(
  settlement: Pick<ChatRequestSettlement, "outcome" | "byName">,
): OutcomeLook {
  const look = outcomeLook(settlement.outcome);
  const by = VERDICT_BY[settlement.outcome];
  return by === undefined || settlement.byName === undefined
    ? look
    : { ...look, verdict: `${by} ${settlement.byName}` };
}

/** The same for a request to hear more in a place, which offers Allow and Not now. */
export function listeningLook(
  settlement: Pick<ChatRequestSettlement, "outcome" | "byName">,
): OutcomeLook {
  if (settlement.outcome === "denied")
    return { ...SKIPPED, verdict: "Not now" };
  const look = permissionLook(settlement);
  return settlement.outcome === "allowedOnce" && settlement.byName === undefined
    ? { ...look, verdict: "Allowed" }
    : look;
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
