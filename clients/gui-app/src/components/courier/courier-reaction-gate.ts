import { chatSubscribeHostHandlesPersonReaction } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { getNegotiatedStreamMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { useNegotiatedStreamMethodVersion } from "@/hooks/host/use-host-supports-method";

/**
 * Whether a host whose chat line negotiated `chatLine` takes a person's
 * reaction: the ONE place the app decides it. React is offered
 * ({@link useHostServesPersonReactions}) and a reaction is sent
 * ({@link hostServesPersonReactions}, read again at the send) only where this
 * says so. Fail-closed: no handshake yet, or an unknown host, takes none.
 *
 * Only a host that handles reactions (chat.subscribe 1.56) takes one: a host
 * on 1.53–1.55 was released without the host half and would run the reaction
 * as a typed message. Reading reactions (rows, pills, flags) is the schema's
 * gate, `chatSubscribeSupportsPersonReaction` (1.53), not this.
 */
function servesPersonReactions(chatLine: SchemaVersion | null): boolean {
  return chatSubscribeHostHandlesPersonReaction(chatLine);
}

/** Whether the chat's serving host takes a reaction, read now: for the send. */
export function hostServesPersonReactions(hostId: string | null): boolean {
  return (
    hostId !== null &&
    servesPersonReactions(
      getNegotiatedStreamMethodVersion(hostId, "chat.subscribe"),
    )
  );
}

/**
 * Whether the chat's serving host takes a reaction, kept current: it changes
 * when the host's line is negotiated again, so a reconnect to an older host
 * takes React away.
 */
export function useHostServesPersonReactions(hostId: string | null): boolean {
  return servesPersonReactions(
    useNegotiatedStreamMethodVersion(hostId, "chat.subscribe"),
  );
}
