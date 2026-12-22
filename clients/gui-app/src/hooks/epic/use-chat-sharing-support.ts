import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { hostCarriesChatPrivacyHierarchy } from "@/lib/chats/chat-privacy-hierarchy";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useServedByCloud } from "@/lib/host/serving-decision";

/**
 * The visibility RPC's method name, shared by the capability gate and the
 * mutation so the two can never name different methods.
 */
export const SET_CLOUD_CHAT_VISIBILITY_METHOD = "epic.setCloudChatVisibility";

/**
 * The per-task sharing-default RPC's method name, shared by the capability
 * gate and the mutation so the two can never name different methods.
 */
export const SET_CHAT_SHARING_DEFAULT_METHOD = "epic.setChatSharingDefault";

/**
 * Whether the per-chat Share / Make private affordance is offered, and how:
 *
 * - `"available"`: the session's host answers `epic.setCloudChatVisibility`.
 * - `"disabled"`: Traycer cloud serves the task and does not answer it. The
 *   entry is shown, not pressable, like the other controls that need a
 *   computer there.
 * - `"hidden"`: a computer that predates the method. It is registered OFF the
 *   released floor with `degrade: { kind: "unsupported" }`, so such a host
 *   negotiates it away rather than failing the handshake, and the entry is not
 *   offered at all.
 *
 * Scoped to the surrounding Epic session's owning host, matching
 * `useEpicSetCloudChatVisibility`. The sidebar is a sibling of the canvas and
 * therefore sits outside every tile-level `TabHostProvider`; its writes belong
 * to the same host that owns the Epic stream.
 *
 * Fails closed while a computer's manifest is still unknown - see
 * {@link useHostSupportsMethod}.
 */
export type CloudChatVisibilitySupport = "available" | "disabled" | "hidden";

export function useCloudChatVisibilitySupport(): CloudChatVisibilitySupport {
  const epicHostId = useEpicSessionHostId();
  const supported = useHostSupportsMethod(
    epicHostId,
    SET_CLOUD_CHAT_VISIBILITY_METHOD,
  );
  const servedByCloud = useServedByCloud();
  if (supported) return "available";
  return servedByCloud ? "disabled" : "hidden";
}

/**
 * Whether the sharing panel's "My agents" master toggle should be offered.
 *
 * Same degrade / hide-never-error rule as {@link useCloudChatVisibilitySupport}'s
 * hidden arm,
 * for `epic.setChatSharingDefault`. The sharing panel is also outside every
 * tile-level `TabHostProvider`, so this checks the Epic session host.
 */
export function useChatSharingDefaultSupported(): boolean {
  const epicHostId = useEpicSessionHostId();
  return useHostSupportsMethod(epicHostId, SET_CHAT_SHARING_DEFAULT_METHOD);
}

/**
 * Whether the Epic session's host passes privacy down a bot's chats through
 * (see `hostCarriesChatPrivacyHierarchy`). The list's `sharingDefault` says
 * whether the server keeps the hierarchy for this task, so a surface also
 * reads that before it offers anything.
 */
export function useChatPrivacyHierarchyHost(
  client: HostClient<HostRpcRegistry> | null,
): boolean {
  const listVersion = useHostNegotiatedMethodVersion(
    client,
    "epic.listCloudChats",
  );
  const setVersion = useHostNegotiatedMethodVersion(
    client,
    SET_CLOUD_CHAT_VISIBILITY_METHOD,
  );
  return hostCarriesChatPrivacyHierarchy(listVersion, setVersion);
}
