import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  getNegotiatedHostMethodVersion,
  getNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

/**
 * The three states a negotiated-version read can be in, for ONE host.
 *
 * - `null` - no client/bound host, no handshake has completed yet, or the
 *   method is present but its canonical version was not recorded. Nothing is
 *   known about whether the method meets a version gate.
 * - `false` - the host completed a handshake and did not advertise the method.
 * - a `{ major, minor }` version - the host advertised it at that version.
 */
export type NegotiatedMethodVersion = SchemaVersion | false | null;

/**
 * The registry read, in the three states above. The registry's own version
 * getter returns `null` for both "unknown" and "absent"; composing it with the
 * stable method set separates known absence. A name-only legacy record leaves
 * a present method's version unknown, which remains `null`, and every consumer
 * shares this one composition rather than re-deriving it.
 *
 * Lives in `lib/` rather than beside the hook that subscribes to it because
 * it is also a DISPATCH-time read: a callback a surface holds across a
 * re-negotiation (History's `refetch`), and the fetcher's post-wait dispatch
 * boundary, must re-derive the gate from the live registry rather than trust
 * the version a render captured - and a fetcher is not a hook.
 */
export function readNegotiatedMethodVersion(
  hostId: string,
  method: string,
): NegotiatedMethodVersion {
  const methods = getNegotiatedHostMethods(hostId);
  if (methods === null) return null;
  if (!methods.has(method)) return false;
  return getNegotiatedHostMethodVersion(hostId, method);
}

/**
 * `epic.createChat` reads `thread` from 1.6 on. An older host's schema strips
 * the key and makes a plain top-level chat, so a request carrying a thread is
 * refused before it is sent to one.
 */
export const CREATE_CHAT_THREAD_REQUIREMENT = {
  method: "epic.createChat",
  version: { major: 1, minor: 6 },
} as const;

/**
 * A chat draft's first Send (`useEpicSendChatDraft`) dispatches
 * `epic.createChat` at 1.8; an older host refuses it at dispatch.
 */
export const CREATE_CHAT_DRAFT_SEND_REQUIREMENT = {
  method: "epic.createChat",
  version: { major: 1, minor: 8 },
} as const;

/**
 * A new thread on another computer than its bot's, or with folders of its own:
 * a 1.8 host refuses it.
 */
export const CREATE_CHAT_THREAD_PLACE_REQUIREMENT = {
  method: "epic.createChat",
  version: { major: 1, minor: 9 },
} as const;

/** The initial message's capture sidecar is part of epic.createChat@1.5. */
export const CREATE_CHAT_ANNOTATION_REQUIREMENT = {
  method: "epic.createChat",
  version: { major: 1, minor: 5 },
} as const;

export function hostCreatesChatWithAnnotations(hostId: string): boolean {
  return supportsCreateChatAnnotations(
    readNegotiatedMethodVersion(
      hostId,
      CREATE_CHAT_ANNOTATION_REQUIREMENT.method,
    ),
  );
}

export function supportsCreateChatAnnotations(
  version: NegotiatedMethodVersion,
): boolean {
  return (
    version !== null &&
    version !== false &&
    version.major === CREATE_CHAT_ANNOTATION_REQUIREMENT.version.major &&
    version.minor >= CREATE_CHAT_ANNOTATION_REQUIREMENT.version.minor
  );
}
