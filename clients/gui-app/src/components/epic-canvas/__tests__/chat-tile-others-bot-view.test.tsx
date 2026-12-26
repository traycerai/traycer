/**
 * The chat tile of a colleague's bot and of a team's. The task keeps no record
 * of such a chat, so only the task's list of cloud chats says that it is a
 * bot's.
 */
import {
  cleanUpOthersBotViewTest,
  COLLEAGUE,
  type CloudChatList,
  askedForWorkersOf,
  drawn,
  eye,
  listed,
  NO_KIND,
  openChatOf,
  resetOthersBotViewTest,
  serveTaskFrom,
  TEAM,
  teamList,
  THIS_CHAT,
  transcriptList,
} from "./chat-tile-others-bot-view-fixture";
import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  CloudChatSummaryV16,
  ListCloudChatsResponseV16,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  setCourierDetailedView,
  setDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  hostState,
} from "./chat-tile-queue-edit-harness";

beforeEach(resetOthersBotViewTest);

afterEach(cleanUpOthersBotViewTest);

function failedRead(): CloudChatList {
  return Promise.reject(
    new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "the computer is out of reach",
      requestId: "cloud-chats",
      method: "epic.listCloudChats",
      fatalDetails: null,
    }),
  );
}

/** An older computer's answer, which ends the read where {@link failedRead} is tried again. */
function unsupportedRead(): CloudChatList {
  return Promise.reject(
    new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message: "this computer lists no chats",
      requestId: "cloud-chats",
      method: "epic.listCloudChats",
      fatalDetails: null,
    }),
  );
}

describe("a bot's chat the task has no record of", () => {
  it.each<readonly [string, string, Partial<CloudChatSummaryV16>]>([
    ["a colleague's bot", COLLEAGUE, {}],
    ["a team's bot a colleague started", TEAM, { isOwnedByViewer: false }],
    ["a team's bot the viewer started", TEAM, { isOwnedByViewer: true }],
  ])(
    "opens %s in its conversation, with the eye, and asks what its workers changed",
    async (_whose, owner, fields) => {
      openChatOf(owner, {
        tagged: true,
        list: () => Promise.resolve(listed(owner, fields)),
      });
      await settleLegendList();

      expect(drawn()).toBe("conversation");
      expect(askedForWorkersOf()).toEqual(THIS_CHAT);
    },
  );

  it("stays as it is when the connection drops and when another computer comes to serve the task", async () => {
    const { rerender } = openChatOf(COLLEAGUE, {
      tagged: true,
      list: () => Promise.resolve(listed(COLLEAGUE, {})),
    });
    await settleLegendList();
    const list = transcriptList();
    const expectAsItWas = async (): Promise<void> => {
      await settleLegendList();
      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("conversation");
    };

    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });
    await expectAsItWas();

    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    serveTaskFrom("other-computer", () => answer.promise);
    rerender();
    await expectAsItWas();

    answer.resolve(failedRead());
    await expectAsItWas();
  });

  it.each([
    ["the tab", true],
    ["the chat's own session", false],
  ])(
    "waits two seconds from the snapshot for the list where %s names the owner, and moves nothing for a later answer",
    async (_namedBy, tagged) => {
      const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
      hostState.firstSnapshotAfterMs = 1_000;
      openChatOf(COLLEAGUE, { tagged, list: () => answer.promise });
      await advanceLegendListTime(2_900);
      expect(drawn()).toBe("loading");
      await advanceLegendListTime(200);
      await settleLegendList();
      expect(drawn()).toBe("transcript");
      const list = transcriptList();

      answer.resolve(listed(COLLEAGUE, {}));
      await settleLegendList();

      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("detailed");
      const press = eye();
      if (press === null) throw new Error("no eye is drawn");
      fireEvent.click(press);
      await settleLegendList();
      expect(drawn()).toBe("conversation");
    },
  );

  it.each([
    ["by this device's default", () => setDefaultDetailedView(true)],
    [
      "by their choice for the chat",
      () => setCourierDetailedView(CHAT_ARTIFACT.id, true),
    ],
  ])(
    "waits for no list for one who sees bots in Detailed view %s",
    async (_how, seeInDetail) => {
      seeInDetail();
      const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
      openChatOf(COLLEAGUE, { tagged: true, list: () => answer.promise });
      await settleLegendList();
      expect(drawn()).toBe("transcript");
      const list = transcriptList();

      answer.resolve(listed(COLLEAGUE, {}));
      await settleLegendList();
      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("detailed");
    },
  );

  it("waits for the list for one who chose this conversation on a device that shows bots in Detailed view", async () => {
    setDefaultDetailedView(true);
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    openChatOf(COLLEAGUE, { tagged: true, list: () => answer.promise });
    await settleLegendList();
    expect(drawn()).toBe("loading");

    answer.resolve(listed(COLLEAGUE, {}));
    await settleLegendList();
    expect(drawn()).toBe("conversation");
  });

  it("turns to the conversation they chose for this chat once a late list says it is a bot's", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, false);
    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    openChatOf(COLLEAGUE, { tagged: true, list: () => answer.promise });
    await advanceLegendListTime(2_100);
    await settleLegendList();
    expect(drawn()).toBe("transcript");

    answer.resolve(listed(COLLEAGUE, {}));
    await settleLegendList();
    expect(drawn()).toBe("conversation");
  });

  it("takes a list that names it without its kind for no answer, and goes by the kind once one says it", async () => {
    const { rerender } = openChatOf(TEAM, {
      tagged: true,
      list: () => Promise.resolve(listed(TEAM, NO_KIND)),
    });
    await settleLegendList();
    expect(drawn()).toBe("transcript");
    const list = transcriptList();
    const expectDetailed = async (): Promise<void> => {
      await settleLegendList();
      expect(transcriptList()).toBe(list);
      expect(drawn()).toBe("detailed");
    };

    serveTaskFrom("other-computer", () => Promise.resolve(listed(TEAM, {})));
    rerender();
    await expectDetailed();

    serveTaskFrom("silent-computer", () => new Promise(() => {}));
    rerender();
    await expectDetailed();
  });

  it("stays the conversation when only the team's own list, which says no kind, is left to name it", async () => {
    const { rerender } = openChatOf(TEAM, {
      tagged: true,
      list: () => Promise.resolve(listed(TEAM, {})),
    });
    await settleLegendList();
    const list = transcriptList();
    expect(drawn()).toBe("conversation");

    teamList.chats = listed(TEAM, NO_KIND).chats;
    serveTaskFrom("older-computer", unsupportedRead);
    rerender();
    await settleLegendList();

    expect(transcriptList()).toBe(list);
    expect(drawn()).toBe("conversation");
  });

  it("draws the transcript at once when the list fails, and keeps it through the next computer's answer", async () => {
    const { rerender } = openChatOf(COLLEAGUE, {
      tagged: true,
      list: failedRead,
    });
    await settleLegendList();
    expect(drawn()).toBe("transcript");
    const list = transcriptList();

    const answer = Promise.withResolvers<ListCloudChatsResponseV16>();
    serveTaskFrom("other-computer", () => answer.promise);
    rerender();
    await settleLegendList();
    expect(drawn()).toBe("transcript");

    answer.resolve(listed(COLLEAGUE, {}));
    await settleLegendList();
    expect(transcriptList()).toBe(list);
    expect(drawn()).toBe("detailed");
  });
});
