import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";

/**
 * The archive RPC's method name, shared by the capability gate and the mutation
 * so the two can never name different methods.
 */
export const SET_CHAT_ARCHIVED_METHOD = "epic.setChatArchived";

/**
 * Whether archive affordances should be offered at all.
 *
 * `epic.setChatArchived` is registered OFF the released floor with
 * `degrade: { kind: "unsupported" }`, so a host predating it negotiates the
 * method away rather than failing the handshake - and every archive affordance
 * (row hover button, row-menu entry, archive visibility filter) disappears on such
 * a host instead of offering an action that cannot work.
 *
 * Used for epic-wide presentation such as the archive filter. Per-record
 * actions check the record's owning host, which may differ from the host
 * serving the epic's replicated list.
 *
 * Fails closed while the host's manifest is still unknown - see
 * {@link useHostSupportsMethod}.
 */
export function useChatArchiveSupported(): boolean {
  const epicHostId = useEpicSessionHostId();
  return useHostSupportsMethod(epicHostId, SET_CHAT_ARCHIVED_METHOD);
}

/**
 * Whether Archive bot is offered for a bot on `hostId`: the host that writes
 * the bot's record takes the archive method.
 */
export function useBotArchiveSupported(hostId: string): boolean {
  const servingHostId = useRecordWriteServingHostId(
    hostId,
    "epic.setChatArchived",
  );
  return useHostSupportsMethod(servingHostId, SET_CHAT_ARCHIVED_METHOD);
}
