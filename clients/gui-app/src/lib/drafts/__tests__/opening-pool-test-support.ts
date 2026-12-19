import { vi } from "vitest";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import * as hostRouting from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import type { DraftWrite } from "@traycer/protocol/host";
import { serializeDraftHeadDocumentV12 } from "@traycer/protocol/persistence/draft/document";
import type { PoolDraft } from "@/lib/drafts/pool-drafts";
import { composerDocument, OWNER_HOST_ID } from "./draft-listing-test-support";

export const surface: { client: object | null } = { client: null };

export function chatDraft(): Extract<PoolDraft, { kind: "chat-composer" }> {
  const draft = composerDocument("draft-1", 1, {
    epicId: "epic-1",
    chatId: "chat-1",
  });
  if (draft.kind !== "chat-composer") throw new Error("fixture kind");
  return draft;
}

/**
 * A surface client bound to `activeHostId` (another computer, or none while
 * the cloud serves). Only the pool requester it hands out may answer.
 */
export function installSurface(activeHostId: string | null) {
  const surfaceRequest = vi.fn();
  const answers: Record<string, unknown> = {
    "drafts.list": { drafts: [chatDraft()], scopeId: "scp_test" },
    "drafts.delete": { deleted: true },
  };
  // An upsert echoes the draft it was given, as the pool does.
  const poolRequest = vi.fn(
    (method: string, params: { readonly draft?: DraftWrite }) =>
      Promise.resolve(
        method === "drafts.upsert"
          ? { draft: { ...chatDraft(), ...params.draft } }
          : (answers[method] ?? {}),
      ),
  );
  const headRequest = vi.fn();
  const requestUser = vi.fn(() => "viewer");
  surface.client = {
    getActiveHostId: () => activeHostId,
    createRequesterForHostId: (hostId: string | null) => ({
      getActiveHostId: () => hostId,
      getRequestContextUserId: requestUser,
      requestAsVersion: hostId === POOL_HOST_ID ? poolRequest : surfaceRequest,
      requestWithSignal: hostId === POOL_HOST_ID ? headRequest : surfaceRequest,
    }),
  };
  return { surfaceRequest, poolRequest, headRequest, answers, requestUser };
}

export function withPool(present: boolean): void {
  vi.spyOn(hostRouting, "readProcessHostRpcTierPlan").mockReturnValue(
    hostRouting.createHostRpcTierPlan(
      present ? poolHostDirectoryEntry("wss://pool.example.invalid/rpc") : null,
    ),
  );
}

export const openings = [
  { chip: "New bot", thread: null, anchorTitle: undefined },
  {
    chip: "New thread",
    thread: { botChatId: "bot-1", anchorMessageId: "anchor-1", anchorAt: 100 },
    anchorTitle: "The build stopped at setup",
  },
];

export async function openingFixture(
  thread: (typeof openings)[number]["thread"],
  anchorTitle: string | undefined,
) {
  const opening = {
    messageId: "message-offline",
    clientActionId: "action-offline",
    thread,
    fork: null,
    ...(anchorTitle !== undefined ? { anchorTitle } : {}),
  };
  const composer = chatDraft();
  const portable = {
    ...composer.portable,
    selection: { from: 1, to: 2 },
    runSettings: {
      harnessId: "claude",
      model: "claude-sonnet",
      permissionMode: "supervised",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    } as const,
  };
  const draft = { ...composer, opening, portable };
  const head = serializeDraftHeadDocumentV12({
    dialect: "draft/v1",
    schemaVersion: { major: 1, minor: 2 },
    kind: "draft",
    surfaceKind: "chat-composer",
    lastTouchedAt: draft.lastTouchedAt,
    target: { epicId: "epic-1", chatId: "chat-1", blockId: null },
    hostLocal: {
      hostId: OWNER_HOST_ID,
      handsBackPoolEdits: true,
      workspace: null,
    },
    portable,
    opening,
  });
  const headSha256 = await webCryptoSha256Hex(utf8Bytes(head));
  return { draft, portable, outcome: { status: "ok", head, headSha256 } };
}
