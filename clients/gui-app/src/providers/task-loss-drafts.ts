import type { JsonContent } from "@traycer/protocol/common/registry";
import { chatDraftAddressFromKey } from "@/lib/drafts/chat-draft-address";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { heldInterviewDrafts } from "@/stores/composer/interview-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

function draftText(node: JsonContent): string | null {
  switch (node.type) {
    case "text":
      return node.text ?? "";
    case "hardBreak":
      return "\n";
    case "codeBlock":
    case "paragraph":
      return node.content?.map(draftText).join("") ?? "";
    case "doc":
    case "bulletList":
    case "orderedList":
    case "listItem":
      return (
        node.content
          ?.map(draftText)
          .filter((part) => part !== null)
          .join("\n") ?? ""
      );
    default:
      return null;
  }
}

// Never copy an attachment, quoted record, another computer's replica or
// question options into the account's copy-only recovery view.
export function unsentTaskText(userId: string, taskId: string): string[] {
  if (currentDraftOwner() !== userId) return [];
  const { drafts, pendingSubmittedDraftDeletes: submitted } =
    useComposerDraftStore.getState();
  const messages: string[] = [];
  for (const [key, row] of Object.entries(drafts)) {
    if (
      !row ||
      row.origin === "replica" ||
      chatDraftAddressFromKey(key)?.epicId !== taskId
    )
      continue;
    if (row.draftId && Object.hasOwn(submitted, row.draftId)) continue;
    messages.push(draftText(row.content) ?? "");
  }
  const fresh =
    useNewConversationModalStore.getState().draftPatchesByEpicId[taskId];
  if (fresh?.content) messages.push(draftText(fresh.content) ?? "");
  for (const { address, draft } of heldInterviewDrafts()) {
    if (address.epicId === taskId)
      for (const answer of draft.answers) messages.push(answer.otherText);
  }
  return messages.filter((text) => text.trim().length > 0);
}
