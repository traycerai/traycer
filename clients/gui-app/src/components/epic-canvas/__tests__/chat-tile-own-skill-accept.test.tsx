/** Where the chat tile of a bot tells that the bot accepted a proposed skill change: once, and never nowhere. */
import "./chat-tile-queue-edit-stubs";
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workerChange } from "@/components/chat/__tests__/worker-skill-change-fixture";
import {
  change,
  OTHER_PERSONS_ENVIRONMENT,
} from "@/components/chat/segments/__tests__/skill-change-test-support";
import { listedCloneComputer } from "@/components/epic-canvas/renderers/__tests__/listed-clone-wire-test-support";
import {
  byAgent,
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
import { emitMessages } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  botSend,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import { readCall } from "./chat-tile-windowed-test-support";
import {
  newSkillStore,
  setServerAhead,
  PROPOSAL,
  BOT,
  ITS_WORKER,
  PROPOSAL_TURN,
  acceptTurns,
  ACCEPT_TURNS,
  acceptInStore,
  failWorkerChanges,
  openWith,
  type LineInTurn,
  skillsLines,
  expectSkillsLines,
  WORKERS_PROPOSAL,
  IN_WORKERS_LINE,
  AT_ACCEPT,
} from "./chat-tile-own-skill-accept-test-support";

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
  shell = newSkillStore();
  store.shell = shell;
  // A computer that serves the task, with which the person is signed in.
  liveCloneFixture.current = listedCloneComputer(
    CHAT_ARTIFACT.hostId,
    "owner-1",
  );
});

afterEach(() => {
  cleanUpQueueEditTileTest();
  setServerAhead(0);
  liveCloneFixture.current?.spine.dispose();
  liveCloneFixture.current = null;
});

describe("a bot's accept of a proposed skill change, in its chat", () => {
  // The second is what older chats, and computers from before the new name, call it.
  it.each(["traycer_finish_skill_review", "traycer_reconcile_skill"])(
    "turns the line of the bot's own proposal into the change, and has none itself, accepted with %s",
    async (tool) => {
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
      emitMessages([opening(), PROPOSAL_TURN, ...acceptTurns(tool)]);

      await expectSkillsLines([["assistant:turn-proposal", "Updated notes"]]);
    },
  );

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
        before: () => failWorkerChanges(),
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
        lines: [IN_WORKERS_LINE, AT_ACCEPT],
      },
    ],
    [
      "a worker in an environment the person is not in, whose own line cannot tell",
      {
        by: ITS_WORKER,
        before: () => {
          shell.skills = [listedSkill({ skillId: "notes", reviewer: false })];
          shell.workerChanges = [
            {
              ...WORKERS_PROPOSAL,
              change: {
                ...PROPOSAL,
                environmentId: OTHER_PERSONS_ENVIRONMENT,
              },
            },
          ];
        },
        lines: [
          ["assistant:turn-message-send", "Proposed a change to notes"],
          AT_ACCEPT,
        ],
      },
    ],
    [
      "another bot's agent, with no wait for the workers' changes",
      {
        by: byAgent({ chatId: "chat-other", botChatId: "chat-other-bot" }),
        before: () => {
          shell.hold("worker-changes");
        },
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
      WORKERS_PROPOSAL,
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
