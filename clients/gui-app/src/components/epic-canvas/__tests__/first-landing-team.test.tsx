import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  publishEnvironmentArmScope,
  useEnvironmentArmChatState,
} from "@/hooks/environment/use-environment-arms";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  FirstLandingContext,
  useLandingDecision,
} from "../first-landing-state";

afterEach(() => {
  cleanup();
  publishEnvironmentArmScope(null, "ready", false, false);
  resetHostConnectionRegistryForTest();
});

function visit() {
  const handle = openStoreForTest({
    epicId: "epic-test",
    userId: "viewer-1",
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  const finish = vi.fn();
  const view = renderHook(
    () => {
      const arm = useEnvironmentArmChatState("epic-test");
      const decide = useLandingDecision({
        handle,
        taskShown: true,
        listAnswered: true,
        listFailed: false,
        awaitingIndex: false,
        chatsAnswered: arm.settled,
        pool: true,
        hasPoolAnswer: true,
        armInterrupted: arm.interrupted,
        cloudFailures: 0,
        fetchingCloud: false,
        askingFirstOpenable: false,
        fetchingFirstOpenable: false,
      });
      return { arm, decide };
    },
    {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <FirstLandingContext value={finish}>{children}</FirstLandingContext>
      ),
    },
  );
  return {
    finish,
    read: () => view.result.current,
    close: () => {
      view.unmount();
      handle.dispose();
    },
  };
}

it("keeps an empty pool result covered through team discovery and the first team chat", () => {
  publishEnvironmentArmScope(null, "directory", false, false);
  const pool = new PoolArmClient();
  const task = visit();
  try {
    task.read().decide("no-target");
    expect(task.finish).not.toHaveBeenCalled();
    act(() =>
      publishEnvironmentArmScope(
        {
          poolHostId: "pool-host",
          client: pool,
          viewerId: "viewer-1",
          environmentIds: ["env-1"],
          environmentIdByTeamId: new Map([["team-1", "env-1"]]),
          supported: new Set(["environment.chats.subscribe"]),
        },
        "ready",
        false,
        false,
      ),
    );
    task.read().decide("no-target");
    expect(task.finish).not.toHaveBeenCalled();
    act(() =>
      pool.armSessions[0].emit(
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          generation: 0,
          chats: [
            {
              identity: {
                taskId: "epic-test",
                chatId: "chat-1",
                ownerUserId: "env-1",
              },
              ownerHostId: "team-host",
              createdAt: 1,
              visibility: "private",
              title: "One",
              isTitleEditedByUser: false,
              parentChatId: null,
              isArchived: false,
              runSettingsSummary: null,
              metadataUpdatedAt: 1,
              headSha256: null,
              publishedAt: null,
              throughRecordSeq: null,
              isOwnedByViewer: false,
            },
          ],
        },
        null,
      ),
    );
    expect(task.read().arm.chats.map((chat) => chat.identity.chatId)).toEqual([
      "chat-1",
    ]);
    task.read().decide({ placed: "tile-1" });
    expect(task.finish).toHaveBeenCalledWith("tile-1");
  } finally {
    task.close();
  }
});
it("does not leave a first visit waiting on unknown chat support", () => {
  publishEnvironmentArmScope(null, "pending", false, false);
  const task = visit();
  try {
    task.read().decide("no-target");
    expect(task.finish).toHaveBeenCalledOnce();
  } finally {
    task.close();
  }
});
