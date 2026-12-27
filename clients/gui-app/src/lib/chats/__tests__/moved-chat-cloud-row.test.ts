import { QueryClient, queryOptions } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import {
  completeChatLiveMoveRequest,
  finishedChatMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import {
  cloudChatListQueryKey,
  cloudChatViewerIdSnapshot,
} from "@/lib/chats/cloud-chat-list-cache";
import { endFinishedMoveByCloudRow } from "@/lib/chats/moved-chat-cloud-row";

const CHAT = { epicId: "epic-1", chatId: "chat-1", ownerUserId: "owner-a" };

afterEach(resetChatLiveMovesForTests);

describe("ending a finished move by the cloud's list", () => {
  it("takes nothing from a list that was asked for before", async () => {
    const queryClient = new QueryClient();
    const list = {
      chats: [
        cloudRowOwnedBy({
          taskId: CHAT.epicId,
          chatId: CHAT.chatId,
          ownerUserId: CHAT.ownerUserId,
          isOwnedByViewer: false,
          ownerHostId: "host-elsewhere",
        }),
      ],
    };
    const answer = Promise.withResolvers<typeof list>();
    const read = queryClient.fetchQuery(
      queryOptions({
        queryKey: cloudChatListQueryKey({
          hostId: "host-source",
          viewerUserId: cloudChatViewerIdSnapshot(),
          taskId: CHAT.epicId,
        }),
        queryFn: () => answer.promise,
      }),
    );
    completeChatLiveMoveRequest({
      ...CHAT,
      sourceHostId: "host-source",
      ownerHostId: "host-target",
      targetLabel: null,
    });
    endFinishedMoveByCloudRow(queryClient, CHAT);

    answer.resolve(list);
    await read;

    expect(finishedChatMove(CHAT)?.hostId).toBe("host-target");

    await queryClient.refetchQueries();

    expect(finishedChatMove(CHAT)).toBeNull();
  });
});
