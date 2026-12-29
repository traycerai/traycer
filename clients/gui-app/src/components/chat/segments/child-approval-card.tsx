import type { ReactNode } from "react";
import { useStore } from "zustand";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { ComposerSlotApprovalQueue } from "@/components/chat/segments/composer-slot-approval-queue";
import { ComposerSlotFileEditApprovalQueue } from "@/components/chat/segments/composer-slot-file-edit-approval-queue";
import {
  OpenChildButton,
  type ChildAgentLink,
} from "@/components/chat/segments/request-permission-card";
import { useApprovalSettingsReachOn } from "@/components/chat/segments/use-approval-settings-reach";
import { useOpenSettingsOnChatHost } from "@/components/chat/segments/use-open-settings-on-chat-host";
import type { ChildChatApproval } from "@/components/chat/use-open-chat-requests";
import {
  chatTileCanAct,
  sessionLetsAct,
} from "@/components/epic-canvas/renderers/chat-tile-session-state";
import { useChatActions } from "@/hooks/chats/use-chat-actions";
import { autoModeRuleDraftWorkspace } from "@/lib/auto-mode/auto-mode-rule-copy";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";

/**
 * An approval a child agent's turn waits on, drawn in its parent's chat by the
 * card the child's own chat draws. The decision goes to the child's session,
 * so the child must be in scope (`ChatAttachmentScopeContext`). Nothing while
 * that session is not held.
 */
export function ChildApprovalCard(props: {
  readonly entry: ChildChatApproval;
  readonly forChild: ChildAgentLink;
}): ReactNode {
  const scope = useChatAttachmentScope();
  const handle = useExistingChatSessionHandle(
    scope?.epicId ?? "",
    scope?.chatId ?? "",
    scope?.hostId ?? null,
  );
  if (handle === null) return null;
  return (
    <div data-request-card="" className="flex min-w-0 flex-col gap-1">
      <ApprovalToAnswer entry={props.entry} handle={handle} />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 text-ui-xs text-muted-foreground">
        <span className="min-w-0 truncate">For {props.forChild.name}</span>
        <OpenChildButton forChild={props.forChild} />
      </div>
    </div>
  );
}

function ApprovalToAnswer(props: {
  readonly entry: ChildChatApproval;
  readonly handle: ChatSessionStoreHandle;
}): ReactNode {
  const { entry, handle } = props;
  const { canOpenJudge, canDraftRule } = useApprovalSettingsReachOn(
    entry.chat.hostId,
  );
  const openSettings = useOpenSettingsOnChatHost();
  const worktreeBinding = useStore(
    handle.store,
    (state) => state.worktreeBinding,
  );
  const canAct = useStore(handle.store, (state) =>
    chatTileCanAct(
      state.connectionStatus,
      sessionLetsAct(state, handle.servingHostId),
      true,
    ),
  );
  const { approvalDecision, fileEditApprovalDecision } = useChatActions(handle);
  if (entry.kind === "fileEdit") {
    return (
      <ComposerSlotFileEditApprovalQueue
        approvals={[entry.card]}
        canAct={canAct}
        onDecision={(approvalId, approved) => {
          fileEditApprovalDecision(approvalId, { approved });
        }}
        highlightedApprovalId={null}
      />
    );
  }
  return (
    <ComposerSlotApprovalQueue
      approvals={[entry.card]}
      canAct={canAct}
      onDecision={(approvalId, approved) => {
        approvalDecision(approvalId, { approved });
      }}
      highlightedApprovalId={null}
      ruleDraftWorkspace={autoModeRuleDraftWorkspace(worktreeBinding)}
      canDraftRule={canDraftRule}
      canOpenJudge={canOpenJudge}
      onOpenSettings={openSettings}
    />
  );
}
