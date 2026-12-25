/** The chat tile of a bot reads what the bot's workers changed, and draws it in the bot's chat. */
import "./chat-tile-queue-edit-stubs";
import { act, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { saidBy } from "@/components/chat/segments/__tests__/skill-change-test-support";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  emitMessages,
  openTile,
  PLAIN,
  publishChat,
} from "./chat-tile-old-history-harness";
import { botSend, opening } from "./chat-tile-courier-reactions-fixtures";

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
    userId: "owner-1",
  }),
}));

let shell: SkillStoreShell;

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  shell = new SkillStoreShell();
  store.shell = shell;
});

afterEach(() => {
  cleanUpQueueEditTileTest();
});

const REPLY = "The release notes are consistent with the changelog.";

/** The bot's chat with its one reply, sent at 100. */
async function openBotChat(): Promise<void> {
  await openTile({ version: 1, state: "new" }, PLAIN);
  emitMessages([opening(), botSend()]);
  await settleLegendList();
  await screen.findByText(REPLY);
  await waitFor(() => {
    expect(shell.callsTo("worker-changes")).toHaveLength(1);
  });
}

describe("the skill changes of a bot's workers in the bot's tile", () => {
  it("draws a change under the reply it came after, once the read answers", async () => {
    const answer = shell.hold("worker-changes");
    shell.workerChanges = [workerChange("notes", 200)];
    await openBotChat();
    expect(screen.queryByText("Updated")).toBeNull();

    answer();

    const verb = await screen.findByText("Updated");
    const line = verb.closest<HTMLElement>("[data-courier-skill-line]");
    if (line === null) throw new Error("no skills line is drawn");
    expect(saidBy(line)).toBe("Updated notes");
    expect(
      screen.getByText(REPLY).compareDocumentPosition(line) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("leaves the chat as it is, with no notice, when the server has no such read", async () => {
    shell.failing.set("worker-changes", {
      kind: "answered",
      status: 404,
      text: null,
    });
    await openBotChat();
    await act(async () => {});
    await settleLegendList();

    expect(screen.getByText(REPLY)).toBeTruthy();
    expect(toast.getToasts()).toEqual([]);
  });

  it.each<
    readonly [string, Partial<CompatibleChatRecordSummary>, readonly object[]]
  >([
    [
      "is read for a bot's chat",
      { chatKind: "bot" },
      [{ taskId: EPIC_ID, chatId: CHAT_ARTIFACT.id }],
    ],
    [
      "is read for a thread's",
      { chatKind: "thread", threadOf: "chat-bot", parentChatId: "chat-bot" },
      [{ taskId: EPIC_ID, chatId: CHAT_ARTIFACT.id }],
    ],
    [
      "is not read for a worker's own",
      { chatKind: "agent", parentChatId: "chat-bot" },
      [],
    ],
  ])("%s", async (_whose, fields, bodies) => {
    // Its host's record alone says what the chat is.
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
    renderChatTile();
    await screen.findByText("Host chat content");
    publishChat(fields, 2);
    await settleLegendList();

    expect(shell.callsTo("worker-changes").map(({ body }) => body)).toEqual(
      bodies,
    );
  });
});
