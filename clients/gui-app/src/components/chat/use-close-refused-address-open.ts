import { useEffect } from "react";
import { toast } from "sonner";
import {
  CHAT_EXPECTATION_MISMATCH_CODE,
  CHAT_EXPECTATION_UNCONFIRMED_CODE,
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  reissueCheckedChatOpenExpectation,
  retireUnmatchedChatOpenInstance,
  sealRefusedChatOpenExpectation,
  type ChatOpenAddress,
  type ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import { AGENT_NOT_IDENTIFIED_NOTICE } from "./located-agent-open";

/**
 * The fatal close the transport raises itself when a session pinned at a
 * version meets a peer that cannot serve it, among other incompatibilities.
 */
const INCOMPATIBLE_CODE = "INCOMPATIBLE";

/**
 * Whether a fatal close states that the peer's `chat.subscribe` line is on
 * major 1 below the minor that carries an open's expectation: the only
 * incompatibility that is evidence of a line, rather than of a missing method,
 * another major or another bridge failure.
 */
function closeVerifiesLineBelowExpectation(
  fatalClose: FatalErrorDetails | null,
): boolean {
  if (fatalClose?.code !== INCOMPATIBLE_CODE) return false;
  return (fatalClose.incompatibleMethods ?? []).some(
    (entry) =>
      entry.method === "chat.subscribe" &&
      entry.hostCanonical !== null &&
      entry.hostCanonical.major === 1 &&
      entry.hostCanonical.minor < CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  );
}

/**
 * Retires every tile opened under an expectation the serving host refused, and
 * says why once. One session per address states one expectation, so the
 * refusal is every tile's under it, in any tab or pane, mounted or not, and
 * none comes back from a reopen or Back/Forward to subscribe without it.
 *
 * It is one step: the expectation is sealed with the instances under it, so
 * no open joins it and a later open at the address files its own, which the
 * refusal never touches; those instances then leave every canvas, with their
 * reopen and Back/Forward entries, in one write. A refusal of an expectation
 * no longer held is not acted on.
 *
 * One close is not a refusal: a CHECKED expectation's session closed because
 * its peer's line is verified below 1.49 (the chat moved to the server pool,
 * or the same peer came back older). That expectation is reissued, so the
 * session is rebuilt unpinned and the tile stays.
 *
 * Only while an expectation is held: the same codes on a session that stated
 * none are not this tile's to act on.
 *
 * The pool answering another chat, or refusing the stated owner, is the
 * identity outcome of this one instance, never a refusal of the address's
 * computer check: an instance that never matched closes alone with its own
 * notice, and one that had matched keeps the identity notice in its body.
 */
export function useCloseRefusedAddressOpen(input: {
  readonly address: ChatOpenAddress;
  /** The observing tile's instance, one of the refused while its tag fits. */
  readonly instanceId: string;
  readonly expectation: ChatOpenExpectationEntry | null;
  readonly fatalClose: FatalErrorDetails | null;
  /** Retires the instances, moving the observer's focus as its close would. */
  readonly retire: (members: ReadonlySet<string>) => void;
  /** The observer's own pool session answered for another chat or owner. */
  readonly poolIdentityMismatch: boolean;
  readonly tagged: boolean;
}): void {
  const { expectation, retire, instanceId, poolIdentityMismatch, tagged } =
    input;
  const { epicId, chatId, hostId } = input.address;
  const fatalCode = input.fatalClose?.code ?? null;
  const contradicted = fatalCode === CHAT_EXPECTATION_MISMATCH_CODE;
  const unconfirmed = fatalCode === CHAT_EXPECTATION_UNCONFIRMED_CODE;
  const unpin =
    expectation !== null &&
    expectation.checked &&
    closeVerifiesLineBelowExpectation(input.fatalClose);
  const token = expectation?.token ?? null;
  useEffect(() => {
    if (token === null || !poolIdentityMismatch || tagged) return;
    const retired = retireUnmatchedChatOpenInstance(
      { epicId, chatId, hostId },
      token,
      instanceId,
    );
    if (retired === null) return;
    retire(retired);
    if (!unconfirmed) {
      toast.error(AGENT_NOT_IDENTIFIED_NOTICE, {
        id: `address-open-refused:${token}:${instanceId}`,
      });
    }
  }, [
    poolIdentityMismatch,
    unconfirmed,
    token,
    retire,
    epicId,
    chatId,
    hostId,
    instanceId,
    tagged,
  ]);
  useEffect(() => {
    if (token === null) return;
    if (unpin) {
      reissueCheckedChatOpenExpectation({ epicId, chatId, hostId }, token);
      return;
    }
    if (poolIdentityMismatch || (!contradicted && !unconfirmed)) return;
    const sealed = sealRefusedChatOpenExpectation(
      { epicId, chatId, hostId },
      token,
      instanceId,
    );
    if (sealed === null) return;
    retire(sealed.members);
    sealed.announce();
    if (contradicted) {
      toast.error(AGENT_NOT_IDENTIFIED_NOTICE, {
        id: `address-open-refused:${token}`,
      });
    }
  }, [
    contradicted,
    unconfirmed,
    poolIdentityMismatch,
    unpin,
    token,
    retire,
    epicId,
    chatId,
    hostId,
    instanceId,
  ]);
}
