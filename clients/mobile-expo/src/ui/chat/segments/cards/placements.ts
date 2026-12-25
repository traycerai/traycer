import { createContext, useContext } from "react";
import type {
  ChatRequestOutcome,
  ChatRequestSettlement,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { courierDayLabel } from "@/components/courier/courier-time-label";
import { useTranscript } from "../context";
import { requestAnswerMessageId } from "../request-answer-id";

/**
 * Where a person's answer sits relative to its request: `adjacent` right
 * after it, so the answer draws nothing; `apart` further down; `hidden` when
 * no person settled it. The list provides it.
 */
export type AnswerPlacement = "adjacent" | "apart" | "hidden";

export const AnswerPlacements = createContext<
  ReadonlyMap<string, AnswerPlacement>
>(new Map());

const verbs: Partial<Record<ChatRequestOutcome, string>> = {
  answered: "answered",
  skipped: "skipped",
  allowedOnce: "allowed",
  allowedInChat: "allowed",
  allowedAlways: "allowed",
  denied: "denied",
  provided: "saved",
  declined: "skipped",
};

/** A day inside a sentence: "today", "yesterday", a weekday, else the date. */
export function dayWord(at: number, now: number): string {
  const label = courierDayLabel(at, now);
  return label === "Today" || label === "Yesterday"
    ? label.toLowerCase()
    : label;
}

/** The link from a settled request down to an answer that sits apart. */
export function useAnswerLink(
  requestId: string,
  settlement: ChatRequestSettlement,
): { readonly label: string; readonly press: () => void } | null {
  const { goTo } = useTranscript();
  const placement = useContext(AnswerPlacements).get(requestId);
  const verb = verbs[settlement.outcome];
  if (placement !== "apart" || verb === undefined) return null;
  return {
    label: `${verb} ${dayWord(settlement.at, Date.now())}`,
    press: () =>
      goTo({ kind: "message", messageId: requestAnswerMessageId(requestId) }),
  };
}
