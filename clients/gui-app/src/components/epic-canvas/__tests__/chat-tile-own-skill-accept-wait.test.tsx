/** What the chat tile of a bot says of an accept while the workers' changes are read: nothing it has to take back. */
import "./chat-tile-queue-edit-stubs";
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { listedCloneComputer } from "@/components/epic-canvas/renderers/__tests__/listed-clone-wire-test-support";
import { SkillStoreShell } from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { emitMessages } from "./chat-tile-old-history-harness";
import { botSend, opening } from "./chat-tile-courier-reactions-fixtures";
import {
  newSkillStore,
  setServerAhead,
  ITS_WORKER,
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
  const TEN_MINUTES = 10 * 60_000;

  it("does the same for a proposal of one of its workers, and says nothing while the workers' changes are read", async () => {
    acceptInStore(ITS_WORKER);
    shell.workerChanges = [WORKERS_PROPOSAL];
    const answer = shell.hold("worker-changes");
    await openWith([opening(), botSend(), ...ACCEPT_TURNS]);
    await waitFor(() => expect(shell.callsTo("history")).not.toHaveLength(0));
    await settleLegendList();
    expect(skillsLines()).toEqual([]);

    answer();

    await expectSkillsLines([IN_WORKERS_LINE]);
  });

  it.each<
    readonly [
      string,
      { readonly before: () => void; readonly lines: readonly LineInTurn[] },
    ]
  >([
    [
      "the worker's line has it",
      {
        before: () => {
          shell.workerChanges = [WORKERS_PROPOSAL];
        },
        lines: [IN_WORKERS_LINE],
      },
    ],
    [
      "the accept has it when they leave the worker out",
      { before: () => {}, lines: [AT_ACCEPT] },
    ],
    [
      "the accept has it when that read fails",
      { before: () => failWorkerChanges(), lines: [AT_ACCEPT] },
    ],
    [
      "the accept has it on a computer that is 10 minutes slow",
      { before: () => setServerAhead(TEN_MINUTES), lines: [AT_ACCEPT] },
    ],
    [
      "the accept has it on a computer that is 10 minutes fast",
      { before: () => setServerAhead(-TEN_MINUTES), lines: [AT_ACCEPT] },
    ],
  ])(
    "says nothing of a proposal made and accepted on screen until the workers' changes are read again, then %s",
    async (_where, { before, lines }) => {
      await openWith([opening(), botSend()]);
      await advanceLegendListTime(5_000);
      expect(shell.callsTo("worker-changes")).toHaveLength(1);

      before();
      acceptInStore(ITS_WORKER);
      emitMessages([opening(), botSend(), ...ACCEPT_TURNS]);
      await advanceLegendListTime(20_000);
      expect(shell.callsTo("history")).not.toHaveLength(0);
      expect(shell.callsTo("worker-changes")).toHaveLength(1);
      expect(skillsLines()).toEqual([]);

      await advanceLegendListTime(5_000);
      expect(shell.callsTo("worker-changes")).toHaveLength(2);
      await expectSkillsLines(lines);
    },
  );
});
