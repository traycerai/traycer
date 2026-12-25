import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/foundation";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import {
  epicHydrateChatV10,
  epicUpdateChatRunSettingsV13,
} from "@traycer/protocol/host/epic/contracts";
import { guiAgentModelOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import { useKeptPicksStore } from "@/stores/composer/kept-picks-store";
import {
  HOST_ID,
  MOCK_HOST_CLIENT,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ARTIFACT,
  EPIC_ID,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  acceptMessage,
  answerHydrate,
  clickSend,
  hostChatSettings,
  mountOnThePool,
  openStream,
  putInComposer,
  resetEvictedSendFixture,
  runningShell,
  sendFramesOf,
  settleEvictedSendHostTier,
  stageRebind,
  streams,
  teardownEvictedSendFixture,
} from "./chat-tile-evicted-send-support";

/** The provider catalog the box offers and the computer lists: Claude with Auto. */
const catalog = vi.hoisted<{ harnesses: GuiHarnessCatalogEntry[] }>(() => ({
  harnesses: [],
}));
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >();
  return {
    ...actual,
    useGuiHarnessCatalogForClient: () => ({
      harnesses: catalog.harnesses,
      harnessesLoading: false,
      harnessesError: null,
      modelsLoading: false,
    }),
    useGuiHarnessesQueryForClient: (
      client: Parameters<typeof actual.useGuiHarnessesQueryForClient>[0],
      activity: Parameters<typeof actual.useGuiHarnessesQueryForClient>[1],
    ) => ({
      ...actual.useGuiHarnessesQueryForClient(client, activity),
      data: { harnesses: catalog.harnesses },
      isPending: false,
      isError: false,
      error: null,
    }),
  };
});

const PICKED_MODEL = "claude-opus";

function claudeWithAuto(): GuiHarnessCatalogEntry {
  return {
    id: "claude",
    label: "claude",
    enabled: true,
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes: ["supervised", "full_access", "auto"],
    nativeAutoJudge: false,
    availabilityPending: false,
    models: ["claude-sonnet", PICKED_MODEL].map((slug) =>
      guiAgentModelOptionSchema.parse({
        harnessId: "claude",
        slug,
        label: slug,
        description: null,
        contextWindow: null,
        maxOutputTokens: null,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [
          { id: "medium", label: "medium", description: null },
        ],
        metadata: {},
      }),
    ),
    modelsLoading: false,
    modelsError: null,
  };
}

/** Every settings write the tile asked for, and how many messages had gone. */
const written: Array<{
  readonly settings: ChatRunSettings;
  readonly messagesSent: number;
}> = [];

function controls() {
  const focused = getFocusedComposerControls();
  if (focused === null) throw new Error("expected composer controls");
  return focused.controls;
}

beforeAll(settleEvictedSendHostTier);

beforeEach(() => {
  resetEvictedSendFixture();
  catalog.harnesses = [claudeWithAuto()];
  // The line Auto is offered from, with what else the send asks the host.
  recordNegotiatedHostManifest(HOST_ID, {
    "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
    "epic.hydrateChat": epicHydrateChatV10.schemaVersion,
    "epic.updateChatRunSettings": epicUpdateChatRunSettingsV13.schemaVersion,
  });
  written.length = 0;
  vi.spyOn(MOCK_HOST_CLIENT, "request").mockImplementation(
    (...args: unknown[]) => {
      const [method, params] = args;
      if (
        method !== "epic.updateChatRunSettings" ||
        typeof params !== "object" ||
        params === null ||
        !("settings" in params)
      )
        return new Promise(() => {});
      written.push({
        settings: chatRunSettingsSchema.parse(params.settings),
        messagesSent: streams.flatMap(sendFramesOf).length,
      });
      return Promise.resolve({ updated: true });
    },
  );
});

afterEach(() => {
  teardownEvictedSendFixture();
  useKeptPicksStore.setState({ byChat: {}, parked: [] });
  resetNegotiatedManifests();
  vi.restoreAllMocks();
});

describe("Auto and a model picked while a message waits for a chat its host dropped", () => {
  it("sends the message with the settings of its press, moves its turn to Auto, and writes the model only after it", async () => {
    hostChatSettings.current = {
      ...hostChatSettings.current,
      permissionMode: "full_access",
    };
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    act(() => controls().setPermission("full_access"));
    // Its send has a folder question to answer, so it still waits in the live
    // chat.
    stageRebind();
    putInComposer(FIRST_TEXT);
    clickSend();

    act(() => controls().selectModel("claude", PICKED_MODEL));
    act(() => controls().setPermission("auto"));
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      [runningShell()],
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    fireEvent.click(await screen.findByTestId("teardown-commit-immediate"));
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(1);
    });
    const frame = sendFramesOf(streams[1])[0];
    expect(frame.settings).toMatchObject({
      model: "claude-sonnet",
      permissionMode: "full_access",
    });
    acceptMessage(streams[1], frame);
    act(() => {
      streams[1].callbacks.onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        runStatus: "running",
        activeTurn: {
          agentMode: "regular",
          sameTurnSteeringSupported: false,
          turnId: "turn-1",
          status: "running",
          harnessId: "claude",
          model: "claude-sonnet",
          profileId: null,
          userMessageId: frame.messageId,
          startedAt: 6,
          updatedAt: 6,
          reasoningEffort: null,
          serviceTier: null,
        },
        turnInProgress: true,
      });
    });

    await waitFor(() => {
      expect(
        streams[1].sent.flatMap((sent) =>
          sent.kind === "activePermissionModeUpdate"
            ? [sent.permissionMode]
            : [],
        ),
      ).toEqual(["auto"]);
    });
    await waitFor(() => {
      expect(
        written.flatMap((write) =>
          write.settings.model === PICKED_MODEL ? [write.messagesSent] : [],
        ),
      ).toEqual([1]);
    });
  });
});
