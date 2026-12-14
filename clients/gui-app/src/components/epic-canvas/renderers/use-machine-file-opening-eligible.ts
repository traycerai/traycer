import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useChatPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ownValue } from "@/lib/own-value";
import { getNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { isWorkspaceAsset } from "./machine-opening-resource";

/** Called under the checked task before selecting the ordinary or bound route. */
export function useMachineFileOpeningEligible(node: EpicCanvasTileRef) {
  const snapshot = node.type === "snapshot-diff";
  const chatId = snapshot ? node.diff.chatId : null;
  const entry = useHostDirectoryEntry(snapshot ? node.hostId : null);
  const viewer = useAuthStore((state) => state.profile?.userId);
  const powers = useChatPowers(chatId ?? "", snapshot ? node.hostId : null);
  const ownChat = useMaybeEpicStore((state) => {
    if (!chatId || ownValue(state.chatRetractions, chatId)) return false;
    const row = ownValue(state.chats.byId, chatId);
    return !!viewer && row?.userId === viewer && row.hostId === node.hostId;
  }, false);
  if (node.type === "workspace-file") return canOpenWorkspaceFile(node);
  if (!snapshot) return false;
  if (!ownChat || powers === "set-aside") return false;
  // An immutable hash read is currently confined to the caller's storage.
  // The live chat's ordinary blob RPC can also prove shared references.
  return (
    node.diff.kind !== "snapshot-hash" ||
    (entry?.owner?.kind === "user" && entry.owner.id === viewer)
  );
}

function canOpenWorkspaceFile(
  node: Extract<EpicCanvasTileRef, { type: "workspace-file" }>,
) {
  const methods = getNegotiatedStreamMethodVersions(node.hostId);
  if (methods && !methods.has("epic.openView")) return false;
  if (!isWorkspaceAsset(node.filePath)) return true;
  const asset = methods?.get("workspace.streamAsset");
  return asset?.major === 1 && asset.minor >= 3;
}
