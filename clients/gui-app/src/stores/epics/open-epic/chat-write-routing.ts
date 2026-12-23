/**
 * Registry-backed writes need a known record-store home. A doc-resident chat
 * can be listed and opened, but the host's record writer cannot mutate it.
 * A stream row whose home is still unknown waits for the list to state it.
 */
import type { ChatProjection } from "./types";

/**
 * Whether one chat mutation may be sent.
 *
 * There is deliberately no "write it to the doc" arm - see the module doc for
 * why that would be the worse failure.
 */
export type ChatWriteRoute =
  /** Addressable: send the registry-backed RPC. */
  | "registry-rpc"
  /**
   * Not addressable on this host yet. The affordance is DISABLED with copy that
   * says so; nothing is sent and nothing is written locally.
   */
  | "unavailable"
  /**
   * The computer the write would be sent to cannot take it now
   * (`readHostCannotTakeWrite`: on Traycer cloud by the cloud's rule, on a
   * computer when it is known to be down). The affordance is shown DISABLED,
   * with no copy of its own; nothing is sent.
   */
  | "computer-needed";

/**
 * Product copy for the disabled arm. Here rather than at four call sites so the
 * four cannot drift into four different explanations of one state.
 */
export const CHAT_NOT_ADOPTED_COPY =
  "This agent isn't adopted by its host yet, so it can't be changed from here.";

export function routeChatWrite(
  chat: ChatProjection | undefined,
): ChatWriteRoute {
  return chat?.docResident === false ? "registry-rpc" : "unavailable";
}
