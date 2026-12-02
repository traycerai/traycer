import { useEffect } from "react";
import { toast } from "sonner";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  clearChatOpenExpectation,
  type ChatOpenAddress,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import {
  AGENT_NOT_CHECKED_NOTICE,
  AGENT_NOT_IDENTIFIED_NOTICE,
} from "./located-agent-open";

/**
 * The fatal close the transport raises itself when the serving host's line is
 * below the version a session was pinned to: a host older than
 * `chat.subscribe@1.49`, which would drop the expectation unread.
 */
const PINNED_LINE_REFUSED_CODE = "INCOMPATIBLE";

/**
 * The notice for a fatal close of a tile opened by address, or `null` when the
 * close is not a refusal of the expectation. The host's mismatch is "could not
 * be identified"; its "cannot confirm" and a serving host too old to read the
 * expectation are "couldn't check".
 */
export function addressOpenRefusalNotice(
  fatalCode: string | null,
): string | null {
  switch (fatalCode) {
    case CHAT_EXPECTATION_MISMATCH_CODE:
      return AGENT_NOT_IDENTIFIED_NOTICE;
    case CHAT_EXPECTATION_UNCONFIRMED_CODE:
    case PINNED_LINE_REFUSED_CODE:
      return AGENT_NOT_CHECKED_NOTICE;
    default:
      return null;
  }
}

/**
 * Closes a tile whose open by address the serving host refused, says why, and
 * forgets the expectation so a later ordinary open of the same chat id is not
 * held to it. Closed first: forgetting it first would rebuild the session
 * without the expectation and open the chat the host just refused.
 *
 * Only while an expectation is held: the same codes on a session that stated
 * none are not this tile's to act on.
 */
export function useCloseRefusedAddressOpen(input: {
  readonly address: ChatOpenAddress;
  readonly expectation: ChatOpenExpectationEntry | null;
  readonly fatalCode: string | null;
  readonly close: () => void;
}): void {
  const { expectation, close } = input;
  const { epicId, chatId, hostId } = input.address;
  const notice =
    expectation === null ? null : addressOpenRefusalNotice(input.fatalCode);
  const token = expectation?.token ?? null;
  useEffect(() => {
    if (notice === null || token === null) return;
    close();
    clearChatOpenExpectation({ epicId, chatId, hostId });
    // Keyed by the expectation, so a re-run of this effect for the same
    // refusal does not stack a second notice.
    toast.error(notice, { id: `address-open-refused:${token}` });
  }, [notice, token, close, epicId, chatId, hostId]);
}
