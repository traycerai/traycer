import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";

export interface BrowserApproval {
  readonly card: ChatApprovalState;
  readonly question: string;
  readonly bot: boolean;
  readonly title: string | null;
  readonly message: string | null;
  readonly facts: NonNullable<ChatApprovalState["displayFacts"]>;
  readonly hideDefaultRule: boolean;
}

function browserDetails(card: ChatApprovalState, question: string) {
  const input = card.input;
  const bot =
    typeof input === "object" && input !== null && !("operation" in input);
  const title =
    bot && "title" in input && typeof input.title === "string"
      ? input.title
      : card.description;
  const message =
    bot && "message" in input && typeof input.message === "string"
      ? input.message
      : null;

  return {
    bot,
    title:
      bot || question === "Allow this action in the browser?" ? title : null,
    message: message === title ? null : message,
  };
}

// The host reserves this display fact for its own browser prompts. Older
// hosts and custom tools with the same name keep their ordinary call card.
export function browserApproval(
  card: ChatApprovalState | null,
): BrowserApproval | null {
  if (card?.toolName !== "request_action_confirmation") return null;
  const fact = card.displayFacts?.find(
    ({ label }) =>
      label === "Browser action" || label === "Browser action (default rule)",
  );
  if (!fact) return null;
  return {
    card,
    question: fact.value,
    ...browserDetails(card, fact.value),
    facts: card.displayFacts?.filter((item) => item !== fact) ?? [],
    hideDefaultRule:
      card.reason?.rule === "Blocked" &&
      fact.label === "Browser action (default rule)",
  };
}
