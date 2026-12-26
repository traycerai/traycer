import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  expectUnits,
  ForceOpenHandle,
  type ForceOpen,
} from "@/components/chat/__tests__/chat-find-drawn-units";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import {
  buildChatFindRows,
  type ChatFindUnit,
} from "@/components/chat/chat-find";
import { queryMountedChatFindUnit } from "@/components/chat/chat-find-highlighter";
import { AssistantMessageBody } from "@/components/chat/chat-message-assistant-body";
import { laidInto } from "@/components/chat/__tests__/worker-skill-change-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  historyVersion,
  listedSkill,
  mountSkillsPageBesideChat,
  NOBODY,
  SIGNED_IN_USER,
  SkillStoreShell,
  unmountSkillsPage,
  waitingChange,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import {
  change,
  expectAsked,
  prepareHarness,
  renderAfterEnvironmentsRead,
  saidBy,
  TEAM_ENVIRONMENT,
  whenHistoryDrawn,
} from "./skill-change-test-support";

const canvas = vi.hoisted(() => ({ openTile: vi.fn() }));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: canvas.openTile }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } =
    await import("@/components/settings/skill-store/__tests__/diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
  coolAllEpics();
  resetSettingsOpenIntentForTests();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
  canvas.openTile.mockClear();
});

const TASK = "worker-skills-row-task";
const TILE = "worker-skills-row";

/** Opens what a match of find is in, or lets it close, in the chat drawn last. */
let forceOpen: ForceOpen;

function holdForceOpen(next: ForceOpen): void {
  forceOpen = next;
}

const STARTED = new Date(2026, 11, 21, 7, 0).getTime();
const MINUTE = 60_000;

/** The bot's workers whose chats this person can open, by chat id. */
const WORKERS = {
  reword: "Reword steps",
  tidy: "Tidy folders",
  links: "Check links",
  long: "Split the release notes by product area (every page that still names the old plan)",
} as const;

/** `skillChange` as the worker `chatId` made it, `minute` minutes into the turn. */
function madeBy(
  chatId: keyof typeof WORKERS,
  minute: number,
  skillChange: ToolCallSkillChange,
): WorkerSkillChange {
  return {
    at: STARTED + minute * MINUTE,
    change: skillChange,
    settles: false,
    worker: { chatId, name: WORKERS[chatId], deleted: false },
  };
}

/** An update of `skillId`, with a version of its own for each `minute`. */
function updated(
  chatId: keyof typeof WORKERS,
  minute: number,
  skillId: string,
): WorkerSkillChange {
  return madeBy(
    chatId,
    minute,
    change({ skillId, version: `${skillId}-at-${String(minute)}` }),
  );
}

/** A change to `skillId` that waited for an admin when it was made. */
function proposed(
  chatId: keyof typeof WORKERS,
  minute: number,
  skillId: string,
): WorkerSkillChange {
  return madeBy(
    chatId,
    minute,
    change({ skillId, version: `${skillId}-proposed`, waiting: true }),
  );
}

/** What a worker did to end the wait of a change: `merged` made a change of its own. */
type Decision = "accepted" | "declined" | "merged";

/** The worker `chatId` ending the wait of a change to `skillId`, as {@link decideInStore} records it. */
function decision(
  chatId: keyof typeof WORKERS,
  minute: number,
  skillId: string,
): WorkerSkillChange {
  return { ...updated(chatId, minute, skillId), settles: true };
}

/** Records what the {@link decision} at `minute` did to the change of {@link proposed}. */
function decideInStore(
  shell: SkillStoreShell,
  minute: number,
  skillId: string,
  as: Decision,
): void {
  const request = `${skillId}-proposed`;
  const settled = {
    accepted: {
      took: "request",
      request,
      by: NOBODY,
      reason: "Fine as it is.",
    },
    declined: { took: "nothing" },
    merged: null,
  } as const;
  shell.histories.set(skillId, [
    historyVersion({
      version: request,
      shared: false,
      decided: as === "merged" ? null : as,
    }),
    historyVersion({
      version: `${skillId}-at-${String(minute)}`,
      settled: settled[as],
    }),
  ]);
}

/** What the bot did itself, `minute` minutes into the turn: a change of its own to `skillId`. */
function ownChange(minute: number, skillId: string): ToolSegment {
  return {
    ...sendTool(`own-${skillId}`, ""),
    toolName: "traycer_save_skill",
    agentMessageSend: null,
    startedAt: STARTED + minute * MINUTE,
    skillChange: change({ skillId }),
  };
}

/** The bot's turn that made `own`, with its workers' `changes` laid into it as the chat does. */
function turnWith(
  own: readonly ToolSegment[],
  changes: readonly WorkerSkillChange[],
): readonly ChatMessage[] {
  const turn: ChatMessage = {
    ...makeMessageAt(1, "assistant", STARTED),
    id: assistantRowId("turn-1"),
    segments: [...own],
  };
  return laidInto([turn], changes, null);
}

/** `turn` as the Detailed view draws it. */
function detailed(turn: readonly ChatMessage[]): ReactNode {
  warmEpic(
    TASK,
    Object.entries(WORKERS).map(([chatId, title]) =>
      chatProjection(chatId, { title }),
    ),
  );
  const task = __getOpenEpicRegistryForTests().peek(TASK);
  if (task === null) throw new Error("the task is not open");
  return (
    <TooltipProvider delayDuration={0}>
      <EpicSessionContext value={task}>
        <EpicViewTabContext value="view-tab">
          <TabHostContext value="host-a">
            <ChatExpansionTestProviders tileInstanceId={TILE}>
              <ForceOpenHandle onReady={holdForceOpen} />
              <AssistantMessageBody
                segments={turn[0].segments}
                backgroundToolBlockIds={new Set()}
                runState={null}
                messageId={turn[0].id}
                turnId={null}
                elapsedStartedAt={STARTED}
                turnHasOnlyAutonomousResumeSegments={false}
                autonomousResumeOwed={false}
                foldedBackgroundEvents={undefined}
                showCompletionFooter={false}
                pausedDurationMs={0}
                pausedSinceMs={null}
                completedAt={null}
                stopped={null}
                meta={null}
                manualRungAnchorId={null}
                routingSettledNoticeId={null}
                nextStepActions={null}
                forkAction={null}
                interviewDeliveryRetry={null}
              />
            </ChatExpansionTestProviders>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </TooltipProvider>
  );
}

/** Mounts `turn` in the Detailed view, with `shell` as the store, and waits for its rows. */
async function mountDetailed(
  shell: SkillStoreShell,
  turn: readonly ChatMessage[],
): Promise<TeamPageHarness> {
  const harness = prepareHarness(shell);
  renderAfterEnvironmentsRead(harness, detailed(turn), {});
  await waitFor(() => expect(rows()).not.toHaveLength(0));
  return harness;
}

/** Every row of workers' changes, top to bottom. */
function rows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-worker-skills-line]"),
  );
}

function onlyRow(): HTMLElement {
  const drawn = rows();
  if (drawn.length !== 1)
    throw new Error(`expected one row, not ${String(drawn.length)}`);
  return drawn[0];
}

/** `words` with the time `container` draws written as the minute of the turn it names. */
function withMinute(container: HTMLElement, words: string): string {
  const time = container.querySelector("time");
  if (time === null) return words;
  const minute = (Date.parse(time.dateTime) - STARTED) / MINUTE;
  return words
    .replace(time.textContent, `minute ${String(minute)}`)
    .replace(/\s+/g, " ");
}

function rowSays(row: HTMLElement): string {
  return withMinute(row, saidBy(row));
}

/** What each entry of the open menu says, top to bottom. */
function entriesSay(): string[] {
  return screen.getAllByRole("menuitem").map((entry) =>
    withMinute(
      entry,
      Array.from(entry.children, (part) => part.textContent)
        .filter((part) => part !== "")
        .join(" "),
    ),
  );
}

/** A store in which the skills `skillIds` have the change of `proposed` waiting. */
function storeWaitingOn(
  skillIds: readonly string[],
  reviewer: boolean,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skillIds.map((skillId) =>
    listedSkill({
      skillId,
      reviewer,
      waiting: [
        waitingChange({ version: `${skillId}-proposed`, name: skillId }),
      ],
    }),
  );
  return shell;
}

describe("where a worker's skill change stands in the Detailed view", () => {
  it("is a row that says who made it, between the bot's own changes, which stay cards", async () => {
    await mountDetailed(
      new SkillStoreShell(),
      turnWith(
        [ownChange(1, "guide"), ownChange(9, "drafts")],
        [updated("reword", 5, "notes")],
      ),
    );

    const row = onlyRow();
    expect(rowSays(row)).toBe("Reword steps updated notes · minute 5");
    const cards = screen.getAllByText("Skill");
    expect(cards).toHaveLength(2);
    expect(
      cards.map(
        (card) =>
          row.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_PRECEDING,
      ),
    ).toEqual([Node.DOCUMENT_POSITION_PRECEDING, 0]);
  });

  it.each<
    readonly [
      string,
      readonly ToolSegment[],
      readonly WorkerSkillChange[],
      readonly string[],
    ]
  >([
    [
      "one row while nothing stands between the changes",
      [],
      [
        updated("reword", 1, "notes"),
        updated("tidy", 2, "notes"),
        updated("links", 3, "notes"),
      ],
      ["3 workers updated notes 3 times · minute 3"],
    ],
    [
      "two rows around what the bot did in between",
      [{ ...ownChange(2, "guide"), toolName: "Read", skillChange: undefined }],
      [updated("reword", 1, "notes"), updated("tidy", 3, "notes")],
      [
        "Reword steps updated notes · minute 1",
        "Tidy folders updated notes · minute 3",
      ],
    ],
    [
      "a row for each environment",
      [],
      [
        updated("reword", 1, "notes"),
        madeBy(
          "tidy",
          2,
          change({ skillId: "drafts", environmentId: "env-personal" }),
        ),
      ],
      [
        "Reword steps updated notes · minute 1",
        "Tidy folders updated drafts · minute 2",
      ],
    ],
  ])("draws %s", async (_what, own, changes, said) => {
    await mountDetailed(new SkillStoreShell(), turnWith(own, changes));

    expect(rows().map(rowSays)).toEqual(said);
  });
});

describe("what a row of workers' skill changes says", () => {
  it("counts the skills of several workers by kind, each once, and what waits", async () => {
    await mountDetailed(
      storeWaitingOn(["plan", "tone"], true),
      turnWith(
        [],
        [
          madeBy(
            "reword",
            1,
            change({ skillId: "guide", operation: "create" }),
          ),
          updated("tidy", 2, "notes"),
          updated("links", 3, "drafts"),
          proposed("long", 4, "plan"),
          updated("reword", 5, "notes"),
          proposed("tidy", 6, "tone"),
        ],
      ),
    );

    await waitFor(() =>
      expect(rowSays(onlyRow())).toBe(
        "4 workers created 1 skill, updated 2, 2 waiting for approval · Review",
      ),
    );
  });

  it("does not count a worker's own accept of what it proposed", async () => {
    const shell = new SkillStoreShell();
    decideInStore(shell, 2, "notes", "accepted");
    const harness = await mountDetailed(
      shell,
      turnWith(
        [],
        [proposed("reword", 1, "notes"), decision("reword", 2, "notes")],
      ),
    );

    await whenHistoryDrawn(shell, harness);
    expect(rowSays(onlyRow())).toMatch(/^Reword steps updated notes · /);
  });

  it.each([
    ["accepted", "Reword steps updated notes · "],
    ["declined", "Reword steps proposed a change to notes · declined"],
    ["merged", "2 workers updated notes · "],
  ] as const)(
    "says who changed the skill when another worker %s what one proposed",
    async (as, words) => {
      const shell = new SkillStoreShell();
      decideInStore(shell, 2, "notes", as);
      const harness = await mountDetailed(
        shell,
        turnWith(
          [],
          [proposed("reword", 1, "notes"), decision("tidy", 2, "notes")],
        ),
      );

      await whenHistoryDrawn(shell, harness);
      expect(rowSays(onlyRow())).toContain(words);
    },
  );

  it.each<
    readonly [
      string,
      {
        readonly changes: readonly WorkerSkillChange[];
        /** What the {@link decision} on `notes` did. */
        readonly as: Decision;
        readonly listed: readonly string[];
        readonly besideNotes: string;
      },
    ]
  >([
    [
      "leaves out a worker that only decided what another on the row proposed",
      {
        changes: [
          proposed("reword", 1, "notes"),
          updated("links", 2, "drafts"),
          decision("tidy", 3, "notes"),
        ],
        as: "accepted",
        listed: ["Reword steps notes minute 1", "Check links drafts minute 2"],
        besideNotes: "Reword steps",
      },
    ],
    [
      "leaves out a worker that only declined what was live here at once",
      {
        changes: [
          madeBy(
            "reword",
            1,
            change({ skillId: "notes", version: "notes-proposed" }),
          ),
          updated("links", 2, "drafts"),
          decision("tidy", 3, "notes"),
        ],
        as: "declined",
        listed: ["Reword steps notes minute 1", "Check links drafts minute 2"],
        besideNotes: "Reword steps",
      },
    ],
    [
      "counts a worker that only declined another change than the live one on the row",
      {
        changes: [
          updated("reword", 1, "notes"),
          updated("reword", 2, "drafts"),
          decision("tidy", 3, "notes"),
        ],
        as: "declined",
        listed: [
          "Reword steps notes minute 1",
          "Reword steps drafts minute 2",
          "Tidy folders notes minute 3",
        ],
        besideNotes: "2 workers",
      },
    ],
    [
      "counts a worker that only decided, where the proposal is not on the row",
      {
        changes: [updated("links", 2, "drafts"), decision("tidy", 3, "notes")],
        as: "accepted",
        listed: ["Check links drafts minute 2", "Tidy folders notes minute 3"],
        besideNotes: "Tidy folders",
      },
    ],
  ])("%s", async (_what, { changes, as, listed, besideNotes }) => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    decideInStore(shell, 3, "notes", as);
    const harness = await mountDetailed(shell, turnWith([], changes));

    await whenHistoryDrawn(shell, harness);
    expect(rowSays(onlyRow())).toBe("2 workers updated 2 skills");
    await user.click(screen.getByRole("button", { name: "2 workers" }));
    expect(entriesSay()).toEqual(listed);
    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("button", { name: "Show these 2 skills" }),
    );
    expect(
      screen.getByRole("menuitem", { name: /^notes/ }).textContent,
    ).toContain(besideNotes);
  });

  it("cuts a long name before its bracket, and says the whole name on hover", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      new SkillStoreShell(),
      turnWith([], [updated("long", 1, "notes")]),
    );

    await user.hover(
      screen.getByRole("button", {
        name: "Split the release notes by product area…",
      }),
    );

    expect((await screen.findByRole("tooltip")).textContent).toBe(WORKERS.long);
  });

  it("changes by itself when an admin decides, and offers a member no Review", async () => {
    const shell = storeWaitingOn(["notes"], false);
    const harness = await mountDetailed(
      shell,
      turnWith([], [proposed("reword", 1, "notes")]),
    );
    await waitFor(() => expect(shell.callsTo("list")).not.toHaveLength(0));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(rowSays(onlyRow())).toBe(
      "Reword steps proposed a change to notes · minute 1",
    );
    expect(screen.queryByText("Review")).toBeNull();

    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.histories.set("notes", [
      historyVersion({
        version: "notes-proposed",
        shared: false,
        decided: "accepted",
      }),
    ]);
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, TEAM_ENVIRONMENT),
      }),
    );

    await waitFor(() =>
      expect(rowSays(onlyRow())).toBe("Reword steps updated notes · minute 1"),
    );
  });
});

describe("a press on the start of the row, which is who", () => {
  it("opens the chat of the one worker it names", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      new SkillStoreShell(),
      turnWith([], [updated("reword", 1, "notes")]),
    );

    await user.click(screen.getByRole("button", { name: "Reword steps" }));

    expect(canvas.openTile.mock.calls).toMatchObject([
      [
        { node: { id: "reword", type: "chat" }, target: { epicId: TASK } },
        "user",
      ],
    ]);
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
  });

  it.each([
    ["deleted", { chatId: "reword", name: "Reword steps", deleted: true }],
    [
      "in no chat this person can open",
      { chatId: "elsewhere", name: "Reword steps", deleted: false },
    ],
  ])(
    "is a name and no button for a worker that is %s",
    async (_why, worker) => {
      await mountDetailed(
        new SkillStoreShell(),
        turnWith([], [{ ...updated("reword", 1, "notes"), worker }]),
      );

      expect(rowSays(onlyRow())).toBe("Reword steps updated notes · minute 1");
      expect(screen.queryByRole("button", { name: "Reword steps" })).toBeNull();
    },
  );

  it("lists the changes of several workers in order of time, and opens the very change pressed", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      new SkillStoreShell(),
      turnWith(
        [],
        [
          updated("reword", 1, "notes"),
          updated("tidy", 2, "notes"),
          updated("reword", 3, "notes"),
        ],
      ),
    );

    await user.click(screen.getByRole("button", { name: "2 workers" }));

    expect(entriesSay()).toEqual([
      "Reword steps minute 1",
      "Tidy folders minute 2",
      "Reword steps minute 3",
    ]);
    await user.click(screen.getAllByRole("menuitem")[1]);
    expectAsked(TEAM_ENVIRONMENT, "notes", {
      kind: "history",
      version: "notes-at-2",
    });
    expect(canvas.openTile).not.toHaveBeenCalled();
  });

  it("names the skill of each change when the row counts several, and opens the review of one that waits", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      storeWaitingOn(["plan"], true),
      turnWith(
        [],
        [updated("reword", 1, "notes"), proposed("tidy", 2, "plan")],
      ),
    );
    await screen.findByRole("button", { name: "Review" });

    await user.click(screen.getByRole("button", { name: "2 workers" }));

    expect(entriesSay()).toEqual([
      "Reword steps notes minute 1",
      "Tidy folders plan minute 2",
    ]);
    await user.click(screen.getAllByRole("menuitem")[1]);
    expectAsked(TEAM_ENVIRONMENT, "plan", {
      kind: "review",
      version: "plan-proposed",
    });
  });
});

describe("a press on the rest of the row, which is what", () => {
  it("opens the one skill it names at its latest change", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      new SkillStoreShell(),
      turnWith(
        [],
        [updated("reword", 1, "notes"), updated("tidy", 2, "notes")],
      ),
    );

    await user.click(screen.getByRole("button", { name: "Open notes" }));

    expectAsked(TEAM_ENVIRONMENT, "notes", {
      kind: "history",
      version: "notes-at-2",
    });
  });

  it("opens a menu of the skills it counts, which says who and when as words and opens a skill or its review", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      storeWaitingOn(["plan"], true),
      turnWith(
        [],
        [
          updated("reword", 1, "notes"),
          proposed("tidy", 2, "plan"),
          updated("links", 3, "notes"),
        ],
      ),
    );
    await screen.findByRole("button", { name: "Review" });
    const openMenu = () =>
      user.click(screen.getByRole("button", { name: "Show these 2 skills" }));

    await openMenu();
    const [plan, notes] = screen.getAllByRole("menuitem");
    expect(within(plan).getByText("plan")).toBeTruthy();
    expect(within(plan).getByText("Tidy folders")).toBeTruthy();
    expect(within(plan).getByText("Review")).toBeTruthy();
    expect(withMinute(plan, plan.textContent)).toContain("minute 2");
    expect(within(notes).getByText("notes")).toBeTruthy();
    expect(within(notes).getByText("2 workers")).toBeTruthy();
    expect(within(notes).queryByRole("button")).toBeNull();

    await user.click(notes);
    expectAsked(TEAM_ENVIRONMENT, "notes", {
      kind: "history",
      version: "notes-at-3",
    });

    await openMenu();
    await user.click(screen.getAllByRole("menuitem")[0]);
    expectAsked(TEAM_ENVIRONMENT, "plan", {
      kind: "review",
      version: "plan-proposed",
    });
    expect(canvas.openTile).not.toHaveBeenCalled();
  });
});

describe("the row with the keyboard", () => {
  it("opens each of its two lists, and has the focus back when one closes", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      new SkillStoreShell(),
      turnWith(
        [],
        [updated("reword", 1, "notes"), updated("tidy", 2, "drafts")],
      ),
    );

    for (const name of ["2 workers", "Show these 2 skills"]) {
      const button = screen.getByRole("button", { name });
      act(() => button.focus());
      await user.keyboard("{Enter}");
      const [first, second] = await screen.findAllByRole("menuitem");
      await waitFor(() => expect(document.activeElement).toBe(first));
      await user.keyboard("{ArrowDown}");
      await waitFor(() => expect(document.activeElement).toBe(second));
      await user.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(button));
      expect(screen.queryByRole("menu")).toBeNull();
    }
  });

  it.each(["2 workers", "Show these 2 skills"])(
    "has the focus back on “%s” when the skill opened from its list is closed, and opens nothing at a later Escape",
    async (name) => {
      const user = userEvent.setup();
      const shell = storeWaitingOn(["plan"], true);
      shell.addVersion("plan-v1", { "SKILL.md": "now\n" }, {});
      shell.addVersion("plan-proposed", { "SKILL.md": "proposed\n" }, {});
      mountSkillsPageBesideChat(
        shell,
        "admin",
        detailed(
          turnWith(
            [],
            [updated("reword", 1, "notes"), proposed("tidy", 2, "plan")],
          ),
        ),
      );
      await screen.findByRole("table", { name: "Skills" });
      await within(onlyRow()).findByRole("button", { name: "Review" });
      const button = within(onlyRow()).getByRole("button", { name });
      const openList = async (): Promise<HTMLElement> => {
        act(() => button.focus());
        await user.keyboard("{Enter}");
        return screen.findByRole("menu");
      };

      await user.click(within(await openList()).getByText("plan"));
      await screen.findByRole("dialog", { name: "plan" });
      await user.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(button));
      expect(screen.queryByRole("dialog")).toBeNull();

      await openList();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(document.activeElement).toBe(button));
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("stops at who and at what, and nowhere else", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      new SkillStoreShell(),
      turnWith([], [updated("reword", 1, "notes")]),
    );

    await user.tab();
    const stops = [document.activeElement];
    await user.tab();
    stops.push(document.activeElement);
    await user.tab();

    expect(new Set(stops)).toEqual(
      new Set([
        screen.getByRole("button", { name: "Reword steps" }),
        screen.getByRole("button", { name: "Open notes" }),
      ]),
    );
    expect(document.activeElement).toBe(document.body);
  });

  it("opens the worker's chat and the skill", async () => {
    const user = userEvent.setup();
    await mountDetailed(
      new SkillStoreShell(),
      turnWith([], [updated("reword", 1, "notes")]),
    );
    const skill = screen.getByRole("button", { name: "Open notes" });

    act(() => screen.getByRole("button", { name: "Reword steps" }).focus());
    await user.keyboard("{Enter}");
    expect(canvas.openTile).toHaveBeenCalledOnce();
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();

    act(() => skill.focus());
    await user.keyboard("{Enter}");
    expectAsked(TEAM_ENVIRONMENT, "notes", {
      kind: "history",
      version: "notes-at-1",
    });
    expect(canvas.openTile).toHaveBeenCalledOnce();
  });
});

describe("find in the Detailed view", () => {
  /** The one place of `turn` find searches. */
  function searchedUnit(turn: readonly ChatMessage[]): ChatFindUnit {
    const { units } = buildChatFindRows(
      turn,
      TILE,
      new Set(),
      PLAIN_FIND_RENDERING,
    )[0];
    expect(units).toHaveLength(1);
    return units[0];
  }

  /** What `unit` finds is `names`, each lit where the row draws it, and none of `left`. */
  function expectNames(
    unit: ChatFindUnit,
    names: readonly string[],
    left: readonly string[],
  ): void {
    expect(unit.text.split("\n").toSorted()).toEqual(names.toSorted());
    expectUnits([unit], { [unit.unitId]: unit.text }, left);
  }

  it.each<readonly [string, keyof typeof WORKERS, string, readonly string[]]>([
    ["a worker's name", "reword", "Reword steps", ["updated"]],
    [
      "a long name as the row shortens it",
      "long",
      "Split the release notes by product area…",
      ["updated", "the old plan"],
    ],
  ])(
    "finds %s and the skill in the row that names both",
    async (_what, worker, name, left) => {
      const turn = turnWith([], [updated(worker, 1, "drafts")]);
      await mountDetailed(new SkillStoreShell(), turn);

      const unit = searchedUnit(turn);
      expect(unit.owningChain).toEqual([]);
      expectNames(unit, [name, "drafts"], left);
    },
  );

  it.each<
    readonly [
      string,
      readonly WorkerSkillChange[],
      readonly string[],
      readonly string[],
    ]
  >([
    [
      "one worker and several skills",
      [updated("reword", 1, "notes"), updated("reword", 2, "drafts")],
      ["Reword steps", "notes", "drafts"],
      ["updated", "2 skills"],
    ],
    [
      "several workers and one skill",
      [
        updated("reword", 1, "drafts"),
        updated("tidy", 2, "drafts"),
        updated("long", 3, "drafts"),
      ],
      ["Reword steps", "Tidy folders", WORKERS.long, "drafts"],
      ["updated", "3 workers"],
    ],
  ])(
    "shows every name under a row of %s, for as long as a match is on one",
    async (_what, changes, names, left) => {
      const turn = turnWith([], changes);
      await mountDetailed(new SkillStoreShell(), turn);
      const unit = searchedUnit(turn);
      const force = (open: boolean): void => {
        act(() => {
          for (const key of unit.owningChain) forceOpen(key, open);
        });
      };
      const drawn = () => queryMountedChatFindUnit(document.body, unit.unitId);
      const said = rowSays(onlyRow());
      expect(drawn()).toBeNull();

      force(true);
      expectNames(unit, names, left);
      expect(onlyRow().contains(drawn())).toBe(true);
      expect(rowSays(onlyRow())).toBe(said);

      force(false);
      expect(drawn()).toBeNull();
    },
  );

  it("counts a change that joined the row while it was out of view", async () => {
    const first = updated("reword", 1, "notes");
    await mountDetailed(new SkillStoreShell(), turnWith([], [first]));
    cleanup();

    const { text } = searchedUnit(
      turnWith([], [first, updated("tidy", 2, "drafts")]),
    );
    expect(text.split("\n").toSorted()).toEqual([
      "Reword steps",
      "Tidy folders",
      "drafts",
      "notes",
    ]);
  });
});
