/** A teammate reads the published copy of somebody else's bot: what its workers changed is drawn there too. */
import {
  fixtureState,
  installPublishedChatTileHooks,
  mountPublishedChatCanvas,
} from "./published-chat-tile-test-support";
import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PUBLISH,
  publishCloudChat,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { jsonObjectSchema } from "@traycer/protocol/persistence/chat-sync/json";
import {
  WORKER_NAME,
  workerChange,
} from "@/components/chat/__tests__/worker-skill-change-fixture";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  assistantRecord,
  botSend,
  opening,
} from "@/components/epic-canvas/__tests__/chat-tile-courier-reactions-fixtures";
import {
  readCall,
  rowNaming,
} from "@/components/epic-canvas/__tests__/chat-tile-windowed-test-support";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

/** What the tile's calls to the skill store reach. */
const store = vi.hoisted(
  (): { shell: { readonly request: unknown } | null } => ({ shell: null }),
);

vi.mock("@/hooks/skill-store/use-skill-store-reads", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/skill-store/use-skill-store-reads")
  >()),
  useSkillStoreViewer: () => ({
    auth: { skillsRequest: store.shell?.request },
    userId: "teammate",
  }),
}));

// The task holds no record of the chat: only the copy says what it is.
installPublishedChatTileHooks(() => ({
  seedOwnerRecord: false,
  setDetailedChoice: false,
}));

/** The bot's reply, sent at 100, and a later turn of its own. */
const TRANSCRIPT = [
  opening(),
  botSend(),
  { ...opening(), messageId: "message-later", timestamp: 250 },
  assistantRecord("later", 300, [readCall("read-1", 300)]),
].map((message) => jsonObjectSchema.parse(JSON.parse(JSON.stringify(message))));

describe("the skill changes of a bot's workers in a published copy", () => {
  const { openCanvasChat, publishedCanvasChat, renderCanvas, TASK_ID } =
    mountPublishedChatCanvas();
  const chat = publishedCanvasChat(POOL_HOST_ID);
  let shell: SkillStoreShell;

  beforeEach(() => {
    shell = new SkillStoreShell();
    shell.workerChanges = [workerChange("notes", 200)];
    store.shell = shell;
    useAuthStore.setState({
      profile: {
        userId: "teammate",
        userName: "Teammate",
        email: "teammate@example.test",
      },
      contextMetadata: { userId: "teammate", username: "Teammate" },
    });
  });

  /** Opens the copy of somebody else's chat, whose summary says `kind` of it. */
  async function openCopy(
    kind: Pick<CloudChatSummaryV13, "chatKind" | "parentChatId">,
  ): Promise<void> {
    const published = await publishCloudChat({
      ...DEFAULT_PUBLISH,
      cohorts: [TRANSCRIPT],
    });
    fixtureState.cloudResolverFixture = {
      ...published,
      summary: {
        ...published.summary,
        ...kind,
        isOwnedByViewer: false,
        oldHistory: { version: 1, state: "new" },
      },
    };
    openCanvasChat(chat);
    renderCanvas();
    await advanceLegendListTime(0);
    await screen.findAllByText("Can you check the notes?");
    await advanceLegendListTime(0);
  }

  it.each([
    { view: "Focused", detailed: false },
    { view: "Detailed", detailed: true },
  ])(
    "draws one in the turn it was made in, in the $view view",
    async ({ detailed }) => {
      setCourierDetailedView(chat.chatId, detailed);
      await openCopy({ chatKind: "bot", parentChatId: null });

      await waitFor(() => {
        expect(rowNaming("notes")).toBe("assistant:turn-message-send");
      });
      expect(screen.queryByText(WORKER_NAME) !== null).toBe(detailed);
      expect(shell.callsTo("worker-changes").map(({ body }) => body)).toEqual([
        { taskId: TASK_ID, chatId: chat.chatId },
      ]);
    },
  );

  it.each([
    { whose: "a chat of no stated kind", chatKind: undefined, parent: null },
    { whose: "a worker's", chatKind: "agent", parent: "chat-bot" },
  ] as const)("are not read for $whose", async ({ chatKind, parent }) => {
    await openCopy({ chatKind, parentChatId: parent });
    await act(async () => {});

    expect(shell.callsTo("worker-changes")).toEqual([]);
  });
});
