import {
  setDraftAside,
  endDraftAside,
} from "@/lib/factory-dashboard/drafted-requests";
import { updateRequestDraft } from "@/components/chat/segments/use-request-session";
import { heldComposerDraftKeyPrefix } from "@/lib/persist";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { QueryClient } from "@tanstack/react-query";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { queryKeys } from "@/lib/query-keys";
import { openLoadedEpicSessionOf } from "@/lib/registries/test-support/epic-session-swap-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useInterviewDraftStore } from "@/stores/composer/interview-draft-store";
import {
  holdComposerDraft,
  storeHeldComposerDraft,
} from "@/stores/composer/held-composer-draft";
import {
  type OwnerCheck,
  deletedChatKey,
  deletionSession,
  observeDeletedChatTiles,
} from "../deleted-chat-tile-observer";

const epicId = "task";
const viewer = "reader";
const ownerUserId = "owner";
const chatId = "local";
const address = { epicId, chatId };
const hostId = "source";
const initial = useEpicCanvasStore.getState();
const tile = {
  id: chatId,
  type: "chat",
  hostId,
  ownerUserId,
  instanceId: "thread",
  name: "Thread",
} as const;
function publication(id: string) {
  return makePublishedChatTileRef({
    taskId: epicId,
    chatId: id,
    hostId: "reader-host",
    ownerHostId: hostId,
    ownerUserId,
    name: "Published",
  });
}
let tabId: string;
let handle: OpenedStoreForTest;
let client: QueryClient;
let stop: () => void;
beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: viewer, userName: viewer, email: "reader@example.com" },
      { userId: viewer, username: viewer },
      [],
    );
  handle = openLoadedEpicSessionOf(epicId, hostId, viewer);
  client = new QueryClient();
  tabId = initial.openEpicTab(epicId, "Task");
  stop = () => {};
});
afterEach(() => {
  stop();
  handle.dispose();
  client.clear();
  useComposerDraftStore.getState().clearDraft(address);
  useInterviewDraftStore.getState().clearDraft(address, "question");
  useEpicCanvasStore.setState(initial, true);
  useAuthStore.getState().setSignedOut();
});
function observe(...cloudIds: string[]) {
  stop = observeDeletedChatTiles({
    ...deletionSession(handle),
    viewer,
    client,
    deleted: new Set(cloudIds.map((id) => deletedChatKey(id, ownerUserId))),
    onDemand: vi.fn(),
    onOwnerChecks: vi.fn(),
  });
}
const canvas = () => useEpicCanvasStore.getState().canvasByTabId[tabId];
const present = (id: string) => !!canvas()?.tilesByInstanceId[id];
function retract(owner: string, host: string) {
  handle.store.setState({
    chatRetractions: { [chatId]: { [host]: { [owner]: "deleted" } } },
  });
}
it("requires the redirected id from this computer even for two forks by the same owner", async () => {
  initial.openTileInTab(tabId, tile);
  observe(chatId, "cloud");
  expect(present(tile.instanceId)).toBe(true);
  const method = "epic.listChatPublicationTargets";
  for (const host of ["other", hostId]) {
    client.setQueryData(
      [
        ...queryKeys.hostMethod<HostRpcRegistry, typeof method>(host, method, {
          epicId,
          chatIds: [chatId],
        }),
        viewer,
      ],
      { redirected: [{ chatId, publicationChatId: "cloud" }] },
    );
    await Promise.resolve();
    expect(present(tile.instanceId)).toBe(host !== hostId);
  }
});
it("requires an exact owner and origin and only consumes a settled deletion", async () => {
  initial.openTileInTab(tabId, tile);
  observe();
  retract("another", hostId);
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(true);
  retract(ownerUserId, "other");
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(true);
  retract(ownerUserId, hostId);
  handle.store.setState({ chatRetractions: {} });
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(true);
  retract(ownerUserId, hostId);
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(false);
});
it("leaves a legacy restored tab alone without owner evidence", async () => {
  retract(ownerUserId, hostId);
  observe();
  const { ownerUserId: _, ...untagged } = tile;
  initial.openTileInTab(tabId, untagged);
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(true);
});
it("checks the published owner computer instead of the reader for a removal", async () => {
  const copy = publication(chatId);
  initial.openTileInTab(tabId, copy);
  observe();
  retract(ownerUserId, "reader-host");
  await Promise.resolve();
  expect(present(copy.instanceId)).toBe(true);
  retract(ownerUserId, hostId);
  await Promise.resolve();
  expect(present(copy.instanceId)).toBe(false);
});
it("does not close after a viewer change", async () => {
  initial.openTileInTab(tabId, tile);
  observe();
  retract(ownerUserId, hostId);
  useAuthStore.getState().setSignedOut();
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(true);
});
it("retains a late restored tab until both a pending picture and an answer have gone", async () => {
  retract(ownerUserId, hostId);
  observe();
  const composer = useComposerDraftStore.getState();
  const interview = useInterviewDraftStore.getState();
  composer.setSnapshot(
    address,
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "pending",
                fileName: "shot.png",
                mimeType: "image/png",
                size: 3,
                byHashEligible: true,
                b64content: "AAAA",
              },
            },
          ],
        },
      ],
    },
    null,
  );
  initial.openTileInTab(tabId, tile);
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(true);
  interview.saveDraft(address, "question", {
    pageIndex: 0,
    answers: [{ selected: [], otherSelected: true, otherText: "Notes" }],
  });
  composer.clearDraft(address);
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(true);
  interview.clearDraft(address, "question");
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(false);
});
it("leaves uncommitted writing held while access is pending", () => {
  initial.openTileInTab(tabId, tile);
  const empty = { type: "doc", content: [] };
  holdComposerDraft(
    address,
    {
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Held" }] },
        ],
      },
      selection: null,
    },
    empty,
  );
  retract(ownerUserId, hostId);
  observe();
  expect(present(tile.instanceId)).toBe(true);
  storeHeldComposerDraft(address, hostId);
});
it("only retires a published copy if a confirmed delete identifies it", () => {
  const copy = publication("cloud");
  initial.openTileInTab(tabId, copy);
  initial.openTileInTab(tabId, tile);
  initial.closeConfirmedDeletedAgentTiles(epicId, chatId, hostId, {
    ownerUserId,
    publicationChatId: null,
  });
  expect(present(tile.instanceId)).toBe(false);
  expect(present(copy.instanceId)).toBe(true);
  initial.closeConfirmedDeletedAgentTiles(epicId, chatId, hostId, {
    ownerUserId,
    publicationChatId: "cloud",
  });
  expect(present(copy.instanceId)).toBe(false);
});
it("prunes Back history even after the last matching tab was closed", () => {
  const copy = publication("cloud");
  initial.openTileInTab(tabId, copy);
  initial.openTileInTab(tabId, tile);
  const pane = canvas()?.activePaneId;
  if (!pane) throw new Error("Missing pane");
  initial.closeCanvasTab(tabId, pane, copy.instanceId);
  const payload = () =>
    useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
      copy.instanceId
    ];
  expect(payload()).toBeDefined();
  observe("cloud");
  expect(payload()).toBeUndefined();
  expect(present(tile.instanceId)).toBe(true);
});

it("keeps an unsent Other answer through a deletion until the answer is cleared", async () => {
  const answer = (text: string) =>
    updateRequestDraft("choose", (current) => ({
      ...current,
      address,
      fields: {
        choice: { optionIds: [], text, otherSelected: !!text, content: null },
      },
    }));
  initial.openTileInTab(tabId, tile);
  answer("my own answer");
  retract(ownerUserId, hostId);
  observe();
  expect(present(tile.instanceId)).toBe(true);
  answer("");
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(false);
});
it("rechecks an idle tab when another window removes its held writing", async () => {
  const key = heldComposerDraftKeyPrefix(viewer, address) + "other-window";
  const content = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "mine" }] }],
  };
  localStorage.setItem(
    key,
    JSON.stringify({ content, selection: null, from: content, heldAt: 1 }),
  );
  try {
    initial.openTileInTab(tabId, tile);
    retract(ownerUserId, hostId);
    observe();
    expect(present(tile.instanceId)).toBe(true);
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    await Promise.resolve();
    expect(present(tile.instanceId)).toBe(false);
  } finally {
    localStorage.removeItem(key);
  }
});

it("keeps the original draft under an emptied queue edit", async () => {
  const content = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "original" }] },
    ],
  };
  initial.openTileInTab(tabId, tile);
  setDraftAside("editor", { address, content });
  try {
    retract(ownerUserId, hostId);
    observe();
    expect(present(tile.instanceId)).toBe(true);
  } finally {
    endDraftAside("editor");
  }
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(false);
});

it("ignores an owner reply after revocation and never asks for an untagged chat", async () => {
  handle.store.setState({ chatRecordListAuthoritative: true });
  initial.openTileInTab(tabId, tile);
  const { ownerUserId: _, ...legacy } = tile;
  initial.openTileInTab(tabId, {
    ...legacy,
    id: "unknown",
    instanceId: "legacy",
  });
  const checks: OwnerCheck[] = [];
  stop = observeDeletedChatTiles({
    ...deletionSession(handle),
    viewer,
    client,
    deleted: new Set(),
    onDemand: vi.fn(),
    onOwnerChecks: (next) => {
      checks.push(...next);
    },
  });
  expect(checks.map((check) => check.chatId)).toEqual([chatId]);
  handle.store.setState({
    chatRetractions: { [chatId]: { [hostId]: { [ownerUserId]: "revoked" } } },
  });
  checks[0].confirm();
  await Promise.resolve();
  expect(present(tile.instanceId)).toBe(true);
  expect(present("legacy")).toBe(true);
});
