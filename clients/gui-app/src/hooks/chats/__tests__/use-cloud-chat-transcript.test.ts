import { describe, expect, it } from "vitest";
import type {
  OpenViewMaterial,
  OpenViewRead,
} from "@traycer/protocol/host/open-view";
import type { PublishedChatTileRef } from "@/stores/epics/canvas/types";
import {
  encodeBase64,
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import {
  DEFAULT_PUBLISH,
  publishCloudChat,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import { readPublishedChatMaterial } from "@/hooks/chats/use-cloud-chat-queries";
import { StagedPublishedChat } from "@/hooks/chats/use-cloud-chat-transcript";

async function publishedMaterial() {
  const published = await publishCloudChat(DEFAULT_PUBLISH);
  const head = JSON.stringify({
    resolved: {
      chat: published.summary,
      outcome: {
        status: "ok",
        head: published.headDocument,
        headSha256: published.headSha256,
      },
    },
    payloads: { outcome: { status: "ok", refs: [] } },
    ownerEpoch: 3,
  });
  const node: PublishedChatTileRef = {
    id: "task-1:chat-1:u-1",
    instanceId: "published-pane",
    type: "published-chat",
    name: "Published chat",
    hostId: "reader-host",
    taskId: "task-1",
    chatId: "chat-1",
    ownerUserId: "u-1",
    ownerHostId: "host-origin",
  };
  const read: OpenViewRead = {
    readId: "read-1",
    manifestId: await webCryptoSha256Hex(utf8Bytes(head)),
    cut: {
      revision: published.headSha256,
      anchor: "anchor",
      window: 1,
      empty: false,
    },
  };
  const parts = published.parts.map((part) => ({
    id: part.address.sha256,
    digest: part.address.sha256,
    body: encodeBase64(part.bytes),
  }));
  return { node, read, material: { kind: "published", head, parts } as const };
}

describe("StagedPublishedChat", () => {
  it("stages the complete manifest only after every declared part verifies", async () => {
    const { node, read, material } = await publishedMaterial();
    const controller = new AbortController();

    expect(
      await readPublishedChatMaterial(node, read, material, controller.signal),
    ).not.toBeNull();
    const staged = await StagedPublishedChat.stage(
      node,
      read,
      material,
      controller.signal,
    );
    expect(staged).not.toBeNull();
    expect(staged?.read.readId).toBe("read-1");
    expect(staged?.state.kind).toBe("ready");
    expect(staged?.conversion.messages).toHaveLength(4);
    expect(staged?.conversion.events).toHaveLength(1);

    const partial: OpenViewMaterial = {
      ...material,
      parts: material.parts.slice(0, -1),
    };
    expect(
      await StagedPublishedChat.stage(node, read, partial, controller.signal),
    ).toBeNull();
  });

  it("rejects a manifest whose acknowledged head digest moved", async () => {
    const { node, read, material } = await publishedMaterial();
    const movedRead: OpenViewRead = {
      ...read,
      cut: { ...read.cut, revision: "moved-head" },
    };

    expect(
      await StagedPublishedChat.stage(
        node,
        movedRead,
        material,
        new AbortController().signal,
      ),
    ).toBeNull();
  });
});
