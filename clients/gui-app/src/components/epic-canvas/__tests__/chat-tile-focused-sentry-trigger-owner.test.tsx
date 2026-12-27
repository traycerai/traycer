/** A Focused Sentry trigger request keeps its owner actions on a new chat tile. */
import "./chat-tile-queue-edit-stubs";
import {
  noteNewTaskBot,
  retireNewTaskBotsOf,
} from "@/lib/bots-in-tasks/new-task-bot";
import { act, screen, within } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { BotConnectorSettingsClient } from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { mentionsAnswer } from "@/components/chat/segments/__tests__/connector-right-fixture";
import { listedCloneComputer } from "@/components/epic-canvas/renderers/__tests__/listed-clone-wire-test-support";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";
import { windowedSnapshotWith } from "@/stores/chats/__tests__/request-test-support";
import { WAITING_STAMP } from "@/stores/chats/__tests__/waiting-trigger-test-support";
import { webhookCall } from "@/components/chat/__tests__/webhook-chat-fixtures";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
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

const INSTALL_KEY = "sentry-install-owner-card";
const BLOCK_ID = "sentry-trigger-request";
const PROPOSAL: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: { state: "connected", installKeys: [INSTALL_KEY] },
  dismissed: false,
  heldBecause: "allow",
};

const DESCRIPTORS: ConnectorTriggerDescriptors = {
  providers: [
    {
      provider: "sentry",
      bindingSchema: {
        scopeKinds: ["project"],
        triggers: [
          {
            kind: "issue.created",
            label: "Issue created",
            sender: "system",
            requiresExistingConversation: false,
            addressesBot: false,
            parameters: [
              { key: "levels", type: "string-list", required: false },
            ],
          },
        ],
      },
      installs: [
        { installKey: INSTALL_KEY, accountDisplayName: "Acme Sentry" },
      ],
    },
  ],
};

const client: BotConnectorSettingsClient = {
  signIn: () => ({ identity: "owner-1", session: 1, credential: 1 }),
  subscribe: () => () => undefined,
  send: ({ op }): Promise<BotConnectorSettingsResult> => {
    switch (op) {
      case "bindings.list":
        return Promise.resolve({
          kind: "ok",
          answer: {
            op,
            bindings: [],
            supportsPause: true,
            proposalDecision: { state: "unseen" },
          },
        });
      case "descriptors.list":
        return Promise.resolve({
          kind: "ok",
          answer: { op, descriptors: DESCRIPTORS },
        });
      case "standing.list":
        return Promise.resolve({ kind: "ok", answer: { op, standing: [] } });
      case "mentions.list":
        return Promise.resolve(mentionsAnswer(true));
      default:
        return Promise.resolve({ kind: "not_found" });
    }
  },
};

vi.mock(
  "@/hooks/bot-connectors/bot-connector-settings-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/bot-connectors/bot-connector-settings-client")
    >()),
    useBotConnectorSettingsClient: () => client,
  }),
);

vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: (_host: string, method: string) =>
    method === "chat.triggerProposal",
}));

beforeEach(() => {
  resetQueueEditTileTest();
  onTestFinished(holdChatRecordList());
  noteNewTaskBot(CHAT_ARTIFACT.hostId, EPIC_ID, CHAT_ARTIFACT.id);
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  liveCloneFixture.current = listedCloneComputer(
    CHAT_ARTIFACT.hostId,
    "owner-1",
  );
  installChatOpenExpectation(
    {
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: CHAT_ARTIFACT.hostId,
    },
    { ownerUserId: "owner-1", publicId: null },
    CHAT_ARTIFACT.id,
  );
});

afterEach(() => {
  cleanUpQueueEditTileTest();
  liveCloneFixture.current = null;
  retireNewTaskBotsOf(EPIC_ID);
  __resetChatOpenExpectationsForTests();
});

type Trigger = "ready" | "deferred";
type Access = "owner" | "viewer" | "archived";

function emitSentryTrigger(access: Access, trigger: Trigger): void {
  const turn = assistantRecord("sentry-trigger-asked", 100, [
    {
      ...webhookCall("mcp__traycer_a2a__traycer_propose_trigger", undefined),
      blockId: BLOCK_ID,
      ...(trigger === "ready"
        ? { triggerProposal: PROPOSAL }
        : { deferredTriggerProposal: WAITING_STAMP }),
    },
  ]);
  const role = access === "viewer" ? "viewer" : "owner";
  const frame = windowedSnapshotWith(
    { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, userId: "owner-1" },
    { role, canAct: role === "owner" },
    [],
  );
  act(() => {
    chatHarness.callbacks().onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        chat: {
          ...frame.snapshot.chat,
          hostId: CHAT_ARTIFACT.hostId,
          archivedAt: access === "archived" ? 1 : null,
        },
        chatRole: { kind: "bot" },
        accessVerdict:
          role === "owner"
            ? { kind: "allowed" }
            : { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
        rowCount: 2,
        tail: { fromOrdinal: 0, messages: [opening(), turn], events: [] },
      },
    });
  });
}

async function mountRequest(access: Access, trigger: Trigger) {
  chatHarness.install(access === "viewer" ? "viewer" : "owner", []);
  renderChatTileForOwner("owner-1");
  await screen.findByText("Host chat content");
  emitSentryTrigger(access, trigger);
  await settleLegendList();
  const card = await screen.findByRole("region", { name: "Proposed trigger" });
  expect(
    screen.getByRole("button", { name: "Detailed view", pressed: false }),
  ).toBeTruthy();
  const task = __getOpenEpicRegistryForTests().get(EPIC_ID);
  expect(task).not.toBeNull();
  expect(task?.store.getState().chats.byId[CHAT_ARTIFACT.id]).toBeUndefined();
  return within(card);
}

describe("a Sentry trigger in a new Focused chat", () => {
  it("shows Needs you and Allow for the confirmed owner while the task record is held", async () => {
    const card = await mountRequest("owner", "ready");
    expect(card.getByText("Needs you")).toBeTruthy();
    const allow = await card.findByRole("button", { name: "Allow" });
    expect(allow.hasAttribute("disabled")).toBe(false);
    expect(card.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(
      await card.findByRole("button", {
        name: /Allow this bot to set up alerts/,
      }),
    ).toBeTruthy();
  });

  it("also gives the confirmed bot owner the deferred trigger’s dismissal", async () => {
    hostState.deferredTriggerSupported = true;
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    onTestFinished(() => focus.mockRestore());
    const card = await mountRequest("owner", "deferred");
    const dismiss = card.getByRole("button", { name: "Not now" });
    expect(dismiss.hasAttribute("disabled")).toBe(false);
  });

  it("does not use the last connection’s grant while waiting for the new host answer", async () => {
    const card = await mountRequest("owner", "ready");
    await card.findByRole("button", { name: "Allow" });
    const host = chatHarness.callbacks();
    act(() => {
      host.onConnectionStatus("reconnecting", null, null, null);
      host.onConnectionStatus("open", null, null, null);
    });
    await settleLegendList();
    const request = screen.getByRole("region", { name: "Proposed trigger" });
    expect(within(request).queryByText("Needs you")).toBeNull();
    expect(within(request).queryByRole("button")).toBeNull();
  });

  it.each(["viewer", "archived"] as const)(
    "keeps a %s request informational",
    async (access) => {
      const card = await mountRequest(access, "ready");
      expect(card.queryByText("Needs you")).toBeNull();
      expect(card.queryByRole("button")).toBeNull();
    },
  );
});
