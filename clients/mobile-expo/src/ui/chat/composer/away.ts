/** Why a chat shows Traycer cloud's copy instead of its own computer. */
export type AwayReason =
  /** The account lists its computer, and that is offline. */
  | "offline"
  /** The account no longer has its computer. */
  | "gone"
  /** Its computer answered that it no longer has the chat. */
  | "refused"
  /** Its computer should be there and has not answered. */
  | "silent";

export type AwayOwner =
  | "viewer"
  | "team"
  /** Another member of the task, by name where that is known. */
  | { readonly name: string | null };

export interface AwayNotice {
  readonly text: string;
  /** Move the chat to another computer, or copy it into a new one. */
  readonly action: "move" | "clone";
}

const COPY = "Showing the last published copy.";

/** What the message field's place says while a chat's computer is away. */
export function awayNotice({
  reason,
  owner,
  computer,
  noun,
  cloneOn,
}: {
  readonly reason: AwayReason;
  readonly owner: AwayOwner;
  /** The name of the chat's computer, where the account has it. */
  readonly computer: string | null;
  readonly noun: string;
  /** The computer a copy would run on. */
  readonly cloneOn: string;
}): AwayNotice {
  if (typeof owner === "object") {
    const who = owner.name ?? "another collaborator";
    const fact =
      reason === "refused"
        ? `This ${noun} belongs to ${who}, and its history isn’t available here.`
        : `This ${noun} belongs to ${who} and runs on their computer, which isn’t connected here.`;
    return {
      text: `${fact} ${COPY} Cloning creates your own bot on ${cloneOn}.`,
      action: "clone",
    };
  }
  if (reason === "gone")
    return {
      text: `${computer ?? `This ${noun}’s computer`} is no longer available. Continue this ${noun} on another computer.`,
      action: "move",
    };
  if (owner === "team")
    return reason === "refused"
      ? {
          text: `This ${noun}’s history isn’t available here. ${COPY}`,
          action: "clone",
        }
      : {
          text: `This ${noun}’s computer isn’t available. ${COPY}`,
          action: "move",
        };
  const named = computer ?? "its computer";
  switch (reason) {
    case "refused":
      return {
        text: `This ${noun}’s history isn’t available on ${named}. Cloning creates a new bot on ${cloneOn}. This one stays on ${named}.`,
        action: "clone",
      };
    case "offline":
      return {
        text: `Continue this ${noun} on another computer while ${named} is offline.`,
        action: "move",
      };
    case "silent":
      return {
        text: `${computer ?? `This ${noun}’s computer`} isn’t answering. ${COPY} You can continue this ${noun} on another computer.`,
        action: "move",
      };
  }
}
