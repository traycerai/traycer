/** A team bot's chat in a window on the person's own computer, whose list of chats leaves it out: its Connect card goes by what the chat's own computer lets them do. */
import "./chat-tile-queue-edit-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { webhookCall } from "@/components/chat/__tests__/webhook-chat-fixtures";
import {
  useCanDismissConnect,
  useCanEditProposals,
  useCanWriteBesideProposals,
  useTriggerBot,
} from "@/components/chat/segments/trigger-proposal-context";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  installHarnessRecordList,
  readHarnessRecordList,
} from "./test-epic-session-record-list";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  holdChatRecordList,
  hostState,
  renderChatTileForOwner,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  assistantRecord,
  opening,
} from "./chat-tile-courier-reactions-fixtures";

/** What the card reads of the person's rights, where the tile draws it. */
function RightsProbe() {
  const rights = {
    owner: useTriggerBot()?.botOwnerKey,
    write: useCanWriteBesideProposals(),
    dismissConnect: useCanDismissConnect(),
    answerOtherCards: useCanEditProposals(),
  };
  return <output data-testid="rights">{JSON.stringify(rights)}</output>;
}

vi.mock("@/components/chat/segments/connector-proposal-live", () => ({
  ConnectorProposalLive: RightsProbe,
}));

const TEAM_ENVIRONMENT = "env_team";

beforeEach(() => {
  resetQueueEditTileTest();
  holdChatRecordList();
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
  installChatOpenExpectation(
    {
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: CHAT_ARTIFACT.hostId,
    },
    { ownerUserId: TEAM_ENVIRONMENT, publicId: null },
    CHAT_ARTIFACT.id,
  );
  hostState.sessionOwnerUserId = TEAM_ENVIRONMENT;
});

afterEach(() => {
  cleanUpQueueEditTileTest();
  __resetChatOpenExpectationsForTests();
});

/** The bot's turn that asks for Sentry, as the chat's computer sends it. */
function emitConnectCard(access: "owner" | "viewer"): void {
  const turn = assistantRecord("asked", 100, [
    {
      ...webhookCall("mcp__traycer_a2a__traycer_propose_connector", undefined),
      connectorProposal: {
        catalogueId: "sentry",
        reason: "To read the issue.",
        dismissed: false,
      },
    },
  ]);
  const callbacks = chatHarness.callbacks();
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: {
                ...frame.snapshot.chat,
                userId: TEAM_ENVIRONMENT,
                messages: [opening(), turn],
              },
            },
          });
        },
      },
      access,
      [],
    );
  });
}

describe("a Connect card in a chat the person's own list leaves out", () => {
  it.each([
    {
      person: "a member the chat's computer lets act",
      access: "owner" as const,
      rights: { write: true, dismissConnect: true, answerOtherCards: false },
    },
    {
      person: "someone who may only look",
      access: "viewer" as const,
      rights: { write: false, dismissConnect: false, answerOtherCards: false },
    },
  ])("follows the computer's answer for $person", async (row) => {
    chatHarness.install(row.access, []);
    renderChatTileForOwner(TEAM_ENVIRONMENT);
    await screen.findByText("Host chat content");
    emitConnectCard(row.access);
    await settleLegendList();

    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("rights").textContent)).toEqual({
        owner: TEAM_ENVIRONMENT,
        ...row.rights,
      }),
    );
    expect(
      __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.getState().chats.byId[
        CHAT_ARTIFACT.id
      ],
    ).toBeUndefined();
  });

  it.each([
    { order: "tab first", archivedAt: null },
    { order: "archived fork first", archivedAt: 100 },
  ])(
    "keeps the team bot's rights with a same-id fork ($order)",
    async ({ archivedAt }) => {
      const list = readHarnessRecordList(EPIC_ID);
      if (list === null) throw new Error("Missing task record list");
      const fork = {
        ...list.rows[0],
        originHostId: "fork-host",
        publicId: "agt-fork",
        archived: archivedAt !== null,
        archivedAt,
      };
      const publish = () =>
        installHarnessRecordList(EPIC_ID, [fork], list.servedBy);
      if (archivedAt !== null) {
        __resetChatOpenExpectationsForTests();
        publish();
        renderChatTileForOwner(undefined);
      } else {
        renderChatTileForOwner(TEAM_ENVIRONMENT);
      }
      await screen.findByText("Host chat content");
      emitConnectCard("owner");
      await settleLegendList();

      const checkCard = () =>
        expect(JSON.parse(screen.getByTestId("rights").textContent)).toEqual({
          owner: TEAM_ENVIRONMENT,
          write: true,
          dismissConnect: true,
          answerOtherCards: false,
        });
      if (archivedAt === null) {
        checkCard();
        act(publish);
      }
      await waitFor(() =>
        expect(
          __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.getState().chats
            .byId[CHAT_ARTIFACT.id],
        ).toMatchObject({
          userId: "owner-1",
          hostId: "fork-host",
          archivedAt,
        }),
      );
      checkCard();
    },
  );
});
