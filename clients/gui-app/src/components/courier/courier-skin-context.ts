import { createContext, useContext } from "react";

/**
 * Whether the components below draw a bot's chat as a conversation: bubbles,
 * cards and the working line, in place of the full transcript. Provided by a
 * bot's chat tile while its Detailed view is off; everywhere else it is false,
 * so a child agent's or a terminal agent's transcript keeps the app's look. A
 * component that changes in the skin reads it and selects its variant
 * explicitly: nothing changes by inheritance.
 */
export const CourierSkinContext = createContext(false);

export function useCourierSkin(): boolean {
  return useContext(CourierSkinContext);
}

const NO_APPROVALS: ReadonlySet<string> = new Set();

/**
 * The approvals of the conversation below that an automatic judge is still
 * deciding, by approval id. The bot is not waiting on the person for these:
 * there is nothing for them to answer until the judge hands one over.
 */
export const CourierJudgingApprovalsContext =
  createContext<ReadonlySet<string>>(NO_APPROVALS);

export function useCourierJudgingApprovals(): ReadonlySet<string> {
  return useContext(CourierJudgingApprovalsContext);
}

/**
 * Whether the bot of the conversation below is working: a turn running, or a
 * message queued to start one.
 */
export const CourierWorkingContext = createContext(false);

export function useCourierWorking(): boolean {
  return useContext(CourierWorkingContext);
}
