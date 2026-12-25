/** Where the chat tile of a bot tells that the bot accepted a proposed skill change: once, and never nowhere. */
import "./chat-tile-queue-edit-stubs";
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  change,
  saidBy,
} from "@/components/chat/segments/__tests__/skill-change-test-support";
import { listedCloneComputer } from "@/components/epic-canvas/renderers/__tests__/listed-clone-wire-test-support";
import {
  byAgent,
  historyVersion,
  listedSkill,
  SkillStoreShell,
  waitingChange,
  type Author,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { emitMessages, openTile, PLAIN } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import { readCall } from "./chat-tile-windowed-test-support";

/** What the tile's calls to the skill store reach. */
const store = vi.hoisted((): { shell: SkillStoreShell | null } => ({
  shell: null,
}));

vi.mock("./chat-tile-queue-edit-captures", async (importActual) => {
  const captures =
    await importActual<typeof import("./chat-tile-queue-edit-captures")>();
  return {
    ...captures,
    NO_CONNECTOR_ACCOUNT: {
      ...captures.NO_CONNECTOR_ACCOUNT,
      skillsRequest: (...call: Parameters<SkillStoreShell["request"]>) =>
        store.shell?.request(...call),
    },
  };
});

vi.mock(
  "@/hooks/environment/use-environment-list-query",
  async (importActual) => ({
    ...(await importActual<
      typeof import("@/hooks/environment/use-environment-list-query")
    >()),
    useEnvironmentListQuery: () => ({
      data: {
        environments: [
          { environmentId: "env-a", ownerKind: "organization", label: "Acme" },
        ],
      },
      error: null,
      isFetched: true,
      fetchStatus: "idle",
    }),
  }),
);

let shell: SkillStoreShell;

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  shell = new SkillStoreShell();
  store.shell = shell;
  // A computer that serves the task, with which the person is signed in.
  liveCloneFixture.current = {
    hostId: CHAT_ARTIFACT.hostId,
    ...listedCloneComputer(CHAT_ARTIFACT.hostId, "owner-1"),
  };
});

afterEach(() => {
  cleanUpQueueEditTileTest();
  liveCloneFixture.current?.spine.dispose();
  liveCloneFixture.current = null;
});

const PROPOSAL = change({
  skillId: "notes",
  version: "notes-proposed",
  waiting: true,
});
const BOT = byAgent({
  kind: "bot",
  chatId: CHAT_ARTIFACT.id,
  botChatId: CHAT_ARTIFACT.id,
});
const ITS_WORKER = byAgent({
  chatId: "chat-worker",
  botChatId: CHAT_ARTIFACT.id,
});

/** The bot's turn that changed a skill with the tool `toolName`. */
function skillTurn(
  messageId: string,
  timestamp: number,
  toolName: string,
  skillChange: ToolCallSkillChange,
): Message {
  return assistantRecord(messageId, timestamp, [
    {
      type: "tool_call",
      blockId: `${messageId}-call`,
      status: "completed",
      timestamp,
      toolName,
      error: null,
      skillChange,
    },
  ]);
}

const PROPOSAL_TURN = skillTurn(
  "proposal",
  100,
  "traycer_save_skill",
  PROPOSAL,
);
/** What the person said next, and the bot's turn that accepted the proposal. */
const ACCEPT_TURNS = [
  { ...opening(), messageId: "message-later", timestamp: 250 },
  skillTurn(
    "accept",
    300,
    "traycer_reconcile_skill",
    change({ skillId: "notes", version: "notes-settled" }),
  ),
];

/** Records that the bot accepted the proposal, which `by` had made. */
function acceptInStore(by: Author): void {
  shell.skills = [listedSkill({ skillId: "notes" })];
  shell.histories.set("notes", [
    historyVersion({
      version: "notes-proposed",
      by,
      shared: false,
      decided: "accepted",
    }),
    historyVersion({
      version: "notes-settled",
      by: BOT,
      settled: {
        took: "request",
        request: "notes-proposed",
        by,
        reason: "Fine as it is.",
      },
    }),
  ]);
}

async function openWith(messages: readonly Message[]): Promise<void> {
  await openTile({ version: 1, state: "new" }, PLAIN);
  emitMessages(messages);
  await settleLegendList();
}

/** The turn a skills line or row of workers is in, and what it says. */
type LineInTurn = readonly [string | undefined, string];

/** Every such line of the chat, from the top. */
function skillsLines(): readonly LineInTurn[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "[data-courier-skill-line], [data-worker-skills-line]",
    ),
    (line) => [
      line.closest<HTMLElement>("[data-message-id]")?.dataset.messageId,
      saidBy(line),
    ],
  );
}

/** The chat says `lines`, and still does once everything it read is drawn. */
async function expectSkillsLines(lines: readonly LineInTurn[]): Promise<void> {
  await waitFor(() => expect(skillsLines()).toEqual(lines));
  await settleLegendList();
  expect(skillsLines()).toEqual(lines);
}

describe("a bot's accept of a proposed skill change, in its chat", () => {
  it("turns the line of the bot's own proposal into the change, and has none itself", async () => {
    shell.skills = [
      listedSkill({
        skillId: "notes",
        waiting: [waitingChange({ version: "notes-proposed" })],
      }),
    ];
    await openWith([opening(), PROPOSAL_TURN]);
    await expectSkillsLines([
      ["assistant:turn-proposal", "Proposed a change to notes · Review"],
    ]);

    acceptInStore(BOT);
    emitMessages([opening(), PROPOSAL_TURN, ...ACCEPT_TURNS]);

    await expectSkillsLines([["assistant:turn-proposal", "Updated notes"]]);
  });

  it("does the same for a proposal of one of its workers", async () => {
    acceptInStore(ITS_WORKER);
    shell.workerChanges = [{ ...workerChange("notes", 200), change: PROPOSAL }];
    await openWith([opening(), botSend(), ...ACCEPT_TURNS]);

    await expectSkillsLines([["assistant:turn-message-send", "Updated notes"]]);
  });

  const AT_ACCEPT = ["assistant:turn-accept", "Updated notes"] as const;

  it.each<
    readonly [
      string,
      {
        readonly by: Author;
        readonly before: () => void;
        readonly lines: readonly LineInTurn[];
      },
    ]
  >([
    [
      "a worker, and the read of the workers' changes fails",
      {
        by: ITS_WORKER,
        before: () => {
          shell.failing.set("worker-changes", {
            kind: "answered",
            status: 404,
            text: null,
          });
        },
        lines: [AT_ACCEPT],
      },
    ],
    [
      "a worker that read leaves out, though it has another change to the skill",
      {
        by: ITS_WORKER,
        before: () => {
          shell.workerChanges = [workerChange("notes", 200)];
        },
        lines: [["assistant:turn-message-send", "Updated notes"], AT_ACCEPT],
      },
    ],
    [
      "the agent of another chat",
      {
        by: byAgent({ chatId: "chat-other" }),
        before: () => {},
        lines: [AT_ACCEPT],
      },
    ],
  ])(
    "is told where it was made for a proposal by %s",
    async (_whose, { by, before, lines }) => {
      acceptInStore(by);
      before();
      await openWith([opening(), botSend(), ...ACCEPT_TURNS]);

      await expectSkillsLines(lines);
    },
  );

  it("leaves the Detailed view to say which worker accepted, where it did", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    acceptInStore(ITS_WORKER);
    shell.workerChanges = [
      { ...workerChange("notes", 200), change: PROPOSAL },
      {
        at: 350,
        change: change({ skillId: "notes", version: "notes-settled" }),
        settles: true,
        worker: { chatId: "chat-tidy", name: "Tidy folders", deleted: false },
      },
    ];
    await openWith([
      opening(),
      botSend(),
      { ...opening(), messageId: "message-later", timestamp: 250 },
      assistantRecord("later", 300, [readCall("read-1", 300)]),
    ]);

    await waitFor(() =>
      expect(skillsLines()).toEqual([
        [
          "assistant:turn-message-send",
          expect.stringMatching(/^Reword steps updated notes\s+· /),
        ],
        [
          "assistant:turn-later",
          expect.stringMatching(/^Tidy folders updated notes\s+· /),
        ],
      ]),
    );
  });
});
