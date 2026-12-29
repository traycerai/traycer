import { useLayoutEffect, useReducer, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { LazyMotion, domMax } from "motion/react";
import {
  chatApprovalStateSchema,
  type ChatApprovalState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { ComposerSlotApprovalQueue } from "@/components/chat/segments/composer-slot-approval-queue";
import { RevertOnEditDialog } from "@/components/chat/segments/revert-on-edit-dialog";
import {
  chatTileUiReducer,
  createInitialChatTileUiState,
  type ChatTileUiAction,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { A2AOpenStoreProvider } from "@/stores/chats/a2a-open-store";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { ChatFindForceStoreProvider } from "@/stores/chats/chat-find-force-store";
import { ChatOpenStoreScopeProvider } from "@/stores/chats/open-store-scope";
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
 *
 * Beside it, an edit's revert question held as the chat tile holds it (its
 * open state and its "Also revert artifacts" choice in the tile's UI state):
 * `openRevertQuestion` and `revertCalls` drive and read it.
 */

declare global {
  interface Window {
    __botChatApprovals?: {
      readonly ready: true;
      readonly decisions: () => ReadonlyArray<readonly [string, boolean]>;
      readonly openRevertQuestion: () => void;
      readonly revertCalls: () => ReadonlyArray<boolean | "keep">;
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

const NESTED_APPROVAL = approval(
  "nested-permission",
  "Use custom server traycer-browser: request action confirmation?",
  {
    toolName: "mcp__traycer-browser__request_action_confirmation",
    input: {
      title: "Comment on EXAMPLE-123",
      message:
        "Add the requested comment to the Sentry issue in example-web-dashboard. The comment will be visible to the team.",
      artifact: {
        type: "draft",
        data: {
          service: "Sentry",
          project: "example-web-dashboard",
        },
      },
    },
  },
);

const BROWSER_ACTION_APPROVAL = approval(
  "browser-action",
  "Browser agent requests confirmation for this operation.",
  {
    toolName: "request_action_confirmation",
    input: {
      title: "Open example.com",
      message: "Use the signed-in session in the current browser.",
      artifact: null,
    },
    displayFacts: [
      {
        label: "Browser action (default rule)",
        value: "Allow this action in the browser?",
      },
    ],
    reason: {
      rule: "Blocked",
      text: "The judge blocked this action and gave no reason.",
      tier: null,
    },
  },
);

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
const revertCalls: Array<boolean | "keep"> = [];
let dispatchQuestion: (action: ChatTileUiAction) => void = () => undefined;

window.__botChatApprovals = {
  ready: true,
  decisions: () => [...decisions],
  openRevertQuestion: () => {
    dispatchQuestion({ type: "setRevertOnEditOpen", open: true });
  },
  revertCalls: () => [...revertCalls],
};

/** An edit's revert question, held and shown as the chat tile does. */
function RevertQuestion(): ReactNode {
  const [state, dispatch] = useReducer(
    chatTileUiReducer,
    undefined,
    createInitialChatTileUiState,
  );
  useLayoutEffect(() => {
    dispatchQuestion = dispatch;
  }, []);
  const close = (): void => {
    dispatch({ type: "setRevertOnEditOpen", open: false });
  };
  return (
    <RevertOnEditDialog
      open={state.revertOnEditOpen}
      onOpenChange={(open) => {
        dispatch({ type: "setRevertOnEditOpen", open });
      }}
      revertArtifacts={state.revertOnEditRevertArtifacts}
      onRevertArtifactsChange={(revertArtifacts) => {
        dispatch({ type: "setRevertOnEditRevertArtifacts", revertArtifacts });
      }}
      onRevert={(revertArtifacts) => {
        revertCalls.push(revertArtifacts);
        close();
      }}
      onDontRevert={() => {
        revertCalls.push("keep");
        close();
      }}
      artifactCount={2}
      queuedCount={0}
    />
  );
}

/**
 * One assistant turn holding a settled approval, drawn by the real assistant
 * body under the Courier skin: a bot's chat shows it as any chat does.
 */
function SettledApprovalRow(props: {
  readonly messageId: string;
  readonly segment: ApprovalSegment;
}): ReactNode {
  const tileInstanceId = "bot-chat-approval-fixture";
  return (
    <ChatOpenStoreScopeProvider value={tileInstanceId}>
      <ActivityGroupOpenStoreProvider store={null}>
        <A2AOpenStoreProvider store={null}>
          <ChatFindForceStoreProvider tileInstanceId={tileInstanceId}>
            <AssistantMessageBody
              turnId={null}
              segments={[props.segment]}
              backgroundToolBlockIds={new Set<string>()}
              runState={null}
              messageId={props.messageId}
              elapsedStartedAt={0}
              turnHasOnlyAutonomousResumeSegments={false}
              autonomousResumeOwed={false}
              foldedBackgroundEvents={undefined}
              showCompletionFooter={false}
              pausedDurationMs={0}
              pausedSinceMs={null}
              completedAt={null}
              stopped={null}
              meta={null}
              manualRungAnchorId={null}
              nextStepActions={null}
              forkAction={null}
              interviewDeliveryRetry={null}
              routingSettledNoticeId={null}
            />
          </ChatFindForceStoreProvider>
        </A2AOpenStoreProvider>
      </ActivityGroupOpenStoreProvider>
    </ChatOpenStoreScopeProvider>
  );
}

export function BotChatApprovals(): ReactNode {
  const scene = new URLSearchParams(window.location.search).get("scene");
  const [pending, setPending] = useState<ReadonlyArray<ChatApprovalState>>(
    () => {
      if (scene === "browser") return [BROWSER_ACTION_APPROVAL];
      return scene === "nested" ? [NESTED_APPROVAL] : PENDING;
    },
  );
  return (
    <CourierSkinContext value>
      <div className="mx-auto flex max-w-2xl flex-col gap-3 bg-canvas p-4 text-canvas-foreground">
        <section
          data-testid="conversation"
          aria-label="Conversation"
          className="flex flex-col gap-2"
        >
          <SettledApprovalRow
            messageId="assistant:settled-approved"
            segment={settled("settled-approved", "bun install", true)}
          />
          <SettledApprovalRow
            messageId="assistant:settled-denied"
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
        <RevertQuestion />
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
