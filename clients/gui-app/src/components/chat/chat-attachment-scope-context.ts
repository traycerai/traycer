import { createContext, use } from "react";

import type {
  RequestOfMethod,
  ResponseOfMethod,
  RequiredHostMethodVersion,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import type {
  ReadChatAttachmentRequest,
  ReadChatAttachmentResponse,
} from "@traycer/protocol/host/epic/chat-attachment";

type ChatAttachmentReadMethod =
  | "epic.readArtifactObject"
  | "epic.readChatAttachment";

/**
 * The signal-bound dispatches for chat attachments and inline artifact objects. Narrower than `HostClient` on purpose - the provider
 * hands its real client straight in (the generic methods instantiate to these),
 * and a test can supply these instead of faking a whole client class
 * through an `as unknown` cast.
 *
 * BOTH are required, and the second is not optional convenience. A read that
 * SELECTS the local-only plane must carry a version floor to the wire, because
 * `plane` is an optional field an older peer strips - so a client that could
 * only offer the plain dispatch would silently restore the cloud fallback the
 * selector exists to refuse. Declaring one and calling the other is how that
 * became a type error rather than a runtime surprise; found by the test agent
 * for this change, because vitest does not type-check.
 */
export interface ChatAttachmentReadClient {
  requestWithSignal<Method extends ChatAttachmentReadMethod>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    signal: AbortSignal | undefined,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>>;
  requestWithSignalRequiringHostMethodVersion(
    method: "epic.readChatAttachment",
    params: ReadChatAttachmentRequest,
    signal: AbortSignal | undefined,
    requiredHostMethodVersion: RequiredHostMethodVersion,
  ): Promise<ReadChatAttachmentResponse>;
}

/**
 * The byte-read scope for chat images and inline artifacts, resolved once per tile.
 *
 * Chat image bytes live on the chat plane now, and `epic.readChatAttachment`
 * takes the owning chat id so the serving host can apply that chat's visibility
 * rule to a local-store hit (see `@traycer/protocol`
 * `host/epic/chat-attachment.ts`). Every render site that shows a chat image is
 * structurally inside exactly one chat, so the id is context rather than a prop
 * threaded through five layers of transcript rendering with no other reason to
 * know it.
 *
 * ## Why the CLIENT is in here too
 *
 * Because resolving it is a `useHostDirectoryList()` query subscription, and a
 * transcript can hold a hundred image thumbnails. Resolving per thumbnail would
 * put a query observer behind every image and force every surface that renders
 * a chat message into a `QueryClientProvider`. The tile already knows which
 * peer serves its transcript, so it resolves that peer's client once and hands
 * it down. `null` is the ordinary "not ready / signed out" value.
 *
 * Deliberately its own context rather than fields borrowed off
 * `ChatPlanActionsContext` (which happens to carry the same epic/chat pair): a
 * byte read has nothing to do with plan actions, and hanging it there would make
 * the plan-action provider load-bearing for image rendering.
 *
 * `null` outside a chat tile - the landing composer and the new-conversation
 * modal both compose images before any chat exists, and both keep the epic-doc
 * byte source they already used.
 */
export interface ChatAttachmentScopeValue {
  readonly epicId: string;
  readonly chatId: string;
  /**
   * The tile's bound host: the identity a read's answer is kept under, so a
   * rendered image keeps its bytes when the serving peer changes.
   */
  readonly hostId: string;
  /**
   * The peer asked for chat-plane bytes: the one serving the chat's
   * transcript. The chat's computer while the chat is live on it, Traycer
   * cloud (`POOL_HOST_ID`) while the chat is at rest, its computer is offline,
   * or its computer evicted it.
   */
  readonly servingHostId: string;
  /**
   * The chat's computer cannot be asked: the bound host is Traycer cloud, or
   * it is known to be unreachable (the reading the tile's own offline notices
   * take), read once per tile. What lives only on the chat's computer
   * (snapshot diffs, an MCP App's session, the workspace) is then not asked.
   * Never true while reachability is still being established.
   */
  readonly computerOutOfReach: boolean;
  /** What an image says while the chat's computer is offline, else null. */
  readonly imageWaitsFor: string | null;
  /**
   * The serving peer's BUILD, from its directory entry; `null` while the
   * directory has not resolved one.
   *
   * Carried alongside the id because a host upgrade keeps its id: Traycer can
   * install and activate a newer build under the same `hostId` with no
   * renderer reload, and `use-chat-image-fetcher.ts` remembers the
   * "this host predates `epic.readChatAttachment`" verdict per BUILD so that
   * upgrade re-probes instead of staying degraded for the session.
   */
  readonly hostVersion: string | null;
  /** Routed to `servingHostId`; `null` until the directory resolves it. */
  readonly client: ChatAttachmentReadClient | null;
}

export const ChatAttachmentScopeContext =
  createContext<ChatAttachmentScopeValue | null>(null);

export function useChatAttachmentScope(): ChatAttachmentScopeValue | null {
  return use(ChatAttachmentScopeContext);
}
