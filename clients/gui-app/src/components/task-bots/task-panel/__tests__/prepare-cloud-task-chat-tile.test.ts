/** The tab made for a task chat this device holds no record of. */
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { beforeEach, describe, expect, it } from "vitest";
import { prepareCloudTaskChatTile } from "@/components/task-bots/task-panel/use-open-cloud-task-chat";
import { TEST_HOST_ID } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

beforeEach(() => {
  settleProcessHostRpcTierPlan(poolEntry);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("prepareCloudTaskChatTile with the owner away, in a build with a pool", () => {
  it.each([
    { known: "known to have no copy", hasNoCopy: true, named: undefined },
    { known: "with nothing known of a copy", hasNoCopy: false, named: "them" },
  ])("opens the chat's own tab for a chat $known", ({ hasNoCopy, named }) => {
    const tile = prepareCloudTaskChatTile({
      taskId: "cloud-tile-task",
      chatId: "their-bot",
      name: "Their bot",
      ownerHostId: "their-host",
      ownerUserId: "them",
      sessionHostId: TEST_HOST_ID,
      hasNoCopy,
      directory: null,
    });

    expect(tile).toMatchObject({
      type: "chat",
      id: "their-bot",
      hostId: "their-host",
    });
    // Named with its owner, the tab can read the chat's copy from the pool.
    expect(tile.type === "chat" ? tile.ownerUserId : null).toBe(named);
  });
});
