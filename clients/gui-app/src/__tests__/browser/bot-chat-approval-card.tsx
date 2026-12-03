import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { LazyMotion, domMax } from "motion/react";
import {
  chatApprovalStateSchema,
  type ChatApprovalState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { ComposerSlotApprovalQueue } from "@/components/chat/segments/composer-slot-approval-queue";
import { CourierSettledApprovalCard } from "@/components/courier/courier-cards";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ApprovalSegment } from "@/stores/composer/chat-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A BOT'S CHAT ANSWERING APPROVALS, in real Chrome: under the real Courier
 * skin (a bot's chat with the Detailed view off), the classic approval queue
 * the chat tile now gives a bot's chat as it does every chat, and the
 * conversation's settled approval cards in the classic words.
 *
 * The queue holds two approvals the person can answer, one a provider asked
 * to be answered on its own (`cautious`) and one still with the judge.
 * `window.__botChatApprovals.decisions()` lists what the queue decided.
 */

declare global {
  interface Window {
    __botChatApprovals?: {
      readonly ready: true;
      readonly decisions: () => ReadonlyArray<readonly [string, boolean]>;
    };
  }
}

/** A minute ago, so the queue's wait line reads as it does in a chat. */
const REQUESTED_AT = Date.now() - 60_000;

function approval(
  approvalId: string,
  command: string,
  extra: Partial<ChatApprovalState>,
): ChatApprovalState {
  return chatApprovalStateSchema.parse({
    approvalId,
    toolName: "bash",
    description: command,
    input: { command },
    requestedAt: REQUESTED_AT,
    kind: "tool",
    planId: null,
    actions: [],
    reason: null,
    reviewing: null,
    ...extra,
  });
}

const PENDING: ReadonlyArray<ChatApprovalState> = [
  approval("test", "bun run test", {}),
  approval("lint", "bun run lint", {}),
  approval("push", "git push --force", { cautious: true }),
  approval("deploy", "./scripts/deploy.sh", { reviewing: "reviewing" }),
];

function settled(
  id: string,
  command: string,
  approved: boolean,
): ApprovalSegment {
  return {
    id,
    kind: "approval",
    toolName: "bash",
    description: command,
    inputSummary: command,
    inputDetail: deriveToolInputDetail("bash", { command }),
    decision: { approved, reason: null },
  };
}

const decisions: Array<readonly [string, boolean]> = [];

window.__botChatApprovals = {
  ready: true,
  decisions: () => [...decisions],
};

export function BotChatApprovals(): ReactNode {
  const [pending, setPending] = useState(PENDING);
  return (
    <CourierSkinContext value>
      <div className="mx-auto flex max-w-2xl flex-col gap-3 bg-canvas p-4 text-canvas-foreground">
        <section
          data-testid="conversation"
          aria-label="Conversation"
          className="flex flex-col gap-2"
        >
          <CourierSettledApprovalCard
            segment={settled("settled-approved", "bun install", true)}
          />
          <CourierSettledApprovalCard
            segment={settled("settled-denied", "rm -rf node_modules", false)}
          />
        </section>
        <ComposerSlotApprovalQueue
          approvals={pending}
          canAct
          onDecision={(approvalId, approved) => {
            decisions.push([approvalId, approved]);
            setPending((current) =>
              current.filter((entry) => entry.approvalId !== approvalId),
            );
          }}
          highlightedApprovalId={null}
          ruleDraftWorkspace={{ remote: null, branch: null }}
          onOpenSettings={() => undefined}
        />
      </div>
    </CourierSkinContext>
  );
}

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(
    <LazyMotion features={domMax}>
      <TooltipProvider>
        <BotChatApprovals />
      </TooltipProvider>
    </LazyMotion>,
  );
}
