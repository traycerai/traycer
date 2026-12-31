/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
import type { ReactNode } from "react";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { CourierLine } from "@/components/courier/courier-line";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  byBot,
  historyVersion,
  type HistoryVersion,
  type SkillStoreShell,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import { change } from "./skill-change-test-support";

/**
 * What the suites of the bot's own skills line share: the cards its host wrote,
 * drawn as the conversation draws them, and what the store's History says of a
 * proposal and of the bot's settling of one.
 */

/** The card the host wrote for a change the tool `toolName` made. */
export function cardOf(
  toolName: string,
  skillChange: ToolCallSkillChange,
): ToolSegment {
  return {
    ...sendTool(`${skillChange.version}-${skillChange.operation}`, ""),
    toolName,
    agentMessageSend: null,
    skillChange,
  };
}

/** The bot's turn that made the changes of `cards`, as its conversation draws it. */
export function drawnTurn(
  cards: readonly ToolSegment[],
): ReadonlyArray<ChatMessage> {
  return projectCourierTranscript({
    messages: [{ ...makeMessage(1, "assistant"), segments: [...cards] }],
    judgingApprovalIds: new Set(),
    exchangePeers: new Map(),
  });
}

/** The line a drawn turn holds, in a region named `label`. */
export function lineOf(
  label: string,
  turn: ReadonlyArray<ChatMessage>,
): ReactNode {
  return (
    <section aria-label={label}>
      <CourierLine item={turn[0].segments[0]} />
    </section>
  );
}

/** The line of the changes a bot saved one after another, in a region named `label`. */
export function line(
  label: string,
  changes: readonly ToolCallSkillChange[],
): ReactNode {
  return lineOf(
    label,
    drawnTurn(changes.map((made) => cardOf("traycer_save_skill", made))),
  );
}

/** A change to `skillId` that waited for an admin when it was made. */
export function proposal(skillId: string): ToolCallSkillChange {
  return change({ skillId, version: `${skillId}-proposed`, waiting: true });
}

/** Records that the change of `proposal` was decided, or left undecided. */
export function endWait(
  shell: SkillStoreShell,
  skillId: string,
  decided: "accepted" | "declined" | null,
): void {
  shell.histories.set(skillId, [
    historyVersion({
      version: `${skillId}-proposed`,
      shared: false,
      decided,
    }),
  ]);
}

/** What a bot's own settling of a proposal did: `merged` made a change of its own. */
export type Settling = "accepted" | "declined" | "merged";

/** What History says of a settling that did `as` to the change `request`. */
export function settledAs(
  as: Settling,
  request: string,
): HistoryVersion["settled"] {
  if (as === "merged") return null;
  if (as === "declined") return { took: "nothing" };
  return {
    took: "request",
    request,
    by: byBot("Scribe"),
    reason: "Fine as it is.",
  };
}

/** The card of the bot settling what waited on `skillId`. */
export function settling(skillId: string): ToolSegment {
  return cardOf(
    "traycer_reconcile_skill",
    change({ skillId, version: `${skillId}-settled` }),
  );
}

/** Records what the settling of `settling` did to the change of `proposal`. */
export function settleInStore(
  shell: SkillStoreShell,
  skillId: string,
  as: Settling,
): void {
  endWait(shell, skillId, as === "merged" ? null : as);
  shell.histories.get(skillId)?.push(
    historyVersion({
      version: `${skillId}-settled`,
      settled: settledAs(as, `${skillId}-proposed`),
    }),
  );
}
