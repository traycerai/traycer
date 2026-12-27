import { createContext } from "react";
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

/** Give labels 6rem before spending space on the sides of a narrow card. */
export const REQUEST_INSET = "px-[clamp(0.25rem,50%_-_3rem,1rem)]";

/**
 * A narrow card gives each action its own row. Measure the card, because a
 * desktop chat between two panels can be narrower than a phone. Keep whole
 * words together even inside a transcript that wraps arbitrary text. Icons
 * can take their own line when the card is narrower than a phone.
 */
export const REQUEST_TARGET =
  "@max-md:h-auto @max-md:min-h-11 @max-md:w-full @max-md:min-w-0 @max-md:py-2 @max-md:whitespace-normal break-normal wrap-normal @max-[8rem]:flex-wrap @max-[8rem]:px-0.5 @max-[8rem]:text-ui-xs";
export const REQUEST_END_TARGET = `ml-auto ${REQUEST_TARGET}`;
export const REQUEST_PROPOSAL_TARGET = REQUEST_TARGET;
export const REQUEST_PRIMARY_TARGET = REQUEST_TARGET;

/** The same browser controls also render in settings and inline service logs. */
export const InConnectorCard = createContext(false);

/** A narrow chat gives the actions a row of their own, even on desktop. */
export const CONNECTOR_ACTION =
  "min-w-0 max-w-full h-auto min-h-8.5 whitespace-normal break-normal wrap-normal @max-md:min-h-11 pointer-coarse:min-h-11 @max-md:flex-[1_0_auto] @max-3xs:basis-full @max-[8rem]:px-1 @max-[8rem]:flex-wrap";

export const CONNECTOR_DISMISS =
  "min-w-0 max-w-full @max-md:min-h-11 pointer-coarse:min-h-11 @max-3xs:w-full @max-[8rem]:px-1 @max-[8rem]:flex-wrap @md:pointer-fine:opacity-0 @md:pointer-fine:pointer-events-none group-hover/connector:opacity-100 group-hover/connector:pointer-events-auto group-focus-within/connector:opacity-100 group-focus-within/connector:pointer-events-auto";
