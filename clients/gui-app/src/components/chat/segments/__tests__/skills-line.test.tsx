import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import {
  expectUnits,
  ForceOpenHandle,
  type ForceOpen,
} from "@/components/chat/__tests__/chat-find-drawn-units";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { buildChatFindRows } from "@/components/chat/chat-find";
import { ChatFindHighlighter } from "@/components/chat/chat-find-highlighter";
import { CourierLine } from "@/components/courier/courier-line";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  byBot,
  historyVersion,
  listedSkill,
  mountSkillsPageBesideChat,
  SIGNED_IN_USER,
  SkillStoreShell,
  unmountSkillsPage,
  waitingChange,
  type HistoryVersion,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import {
  BellKeepingLists,
  change,
  expectAsked,
  mountInChat,
  OTHER_PERSONS_ENVIRONMENT,
  prepareHarness,
  region,
  renderAfterEnvironmentsRead,
  saidBy,
  TEAM_ENVIRONMENT,
  whenHistoryDrawn,
} from "./skill-change-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } =
    await import("@/components/settings/skill-store/__tests__/diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
});

/** The card the host wrote for a change the tool `toolName` made. */
function cardOf(
  toolName: string,
  skillChange: ToolCallSkillChange,
): ToolSegment {
  return {
    ...sendTool(`${skillChange.version}-${skillChange.operation}`, ""),
    toolName,
    agentMessageSend: null,
    skillChange,
  };
}

/** The bot's turn that made the changes of `cards`, as its conversation draws it. */
function drawnTurn(cards: readonly ToolSegment[]): ReadonlyArray<ChatMessage> {
  return projectCourierTranscript({
    messages: [{ ...makeMessage(1, "assistant"), segments: [...cards] }],
    judgingApprovalIds: new Set(),
    exchangePeers: new Map(),
  });
}

/** The line a drawn turn holds, in a region named `label`. */
function lineOf(label: string, turn: ReadonlyArray<ChatMessage>): ReactNode {
  return (
    <section aria-label={label}>
      <CourierLine item={turn[0].segments[0]} />
    </section>
  );
}

/** The line of the changes a bot saved one after another, in a region named `label`. */
function line(
  label: string,
  changes: readonly ToolCallSkillChange[],
): ReactNode {
  return lineOf(
    label,
    drawnTurn(changes.map((made) => cardOf("traycer_save_skill", made))),
  );
}

/** A change to `skillId` that waited for an admin when it was made. */
function proposal(skillId: string): ToolCallSkillChange {
  return change({ skillId, version: `${skillId}-proposed`, waiting: true });
}

/** The skill `skillId` with the change of `proposal` still waiting on it. */
function skillWaiting(skillId: string, reviewer: boolean) {
  return listedSkill({
    skillId,
    reviewer,
    waiting: [waitingChange({ version: `${skillId}-proposed`, name: skillId })],
  });
}

/** Records that the change of `proposal` was decided, or left undecided. */
function endWait(
  shell: SkillStoreShell,
  skillId: string,
  decided: "accepted" | "declined" | null,
): void {
  shell.histories.set(skillId, [
    historyVersion({
      version: `${skillId}-proposed`,
      shared: false,
      decided,
    }),
  ]);
}

/** What a bot's own settling of a proposal did: `merged` made a change of its own. */
type Settling = "accepted" | "declined" | "merged";

/** What History says of a settling that did `as` to the change `request`. */
function settledAs(as: Settling, request: string): HistoryVersion["settled"] {
  if (as === "merged") return null;
  if (as === "declined") return { took: "nothing" };
  return {
    took: "request",
    request,
    by: byBot("Scribe"),
    reason: "Fine as it is.",
  };
}

/** The card of the bot settling what waited on `skillId`. */
function settling(skillId: string): ToolSegment {
  return cardOf(
    "traycer_reconcile_skill",
    change({ skillId, version: `${skillId}-settled` }),
  );
}

/** Records what the settling of `settling` did to the change of `proposal`. */
function settleInStore(
  shell: SkillStoreShell,
  skillId: string,
  as: Settling,
): void {
  endWait(shell, skillId, as === "merged" ? null : as);
  shell.histories.get(skillId)?.push(
    historyVersion({
      version: `${skillId}-settled`,
      settled: settledAs(as, `${skillId}-proposed`),
    }),
  );
}

/** A second change to `notes` that the bot proposed and accepted, and what History says of it. */
const LATER_DECISION = {
  cards: [
    cardOf(
      "traycer_save_skill",
      change({ skillId: "notes", version: "notes-proposed-2", waiting: true }),
    ),
    cardOf(
      "traycer_reconcile_skill",
      change({ skillId: "notes", version: "notes-settled-2" }),
    ),
  ],
  history: [
    historyVersion({
      version: "notes-proposed-2",
      shared: false,
      decided: "accepted",
    }),
    historyVersion({
      version: "notes-settled-2",
      settled: settledAs("accepted", "notes-proposed-2"),
    }),
  ],
};

/**
 * A store in which `waits` and `waits-too` have a change waiting, one to
 * `refused` was declined, and one to `replaced` gave way to another undecided.
 */
function storeWithProposals(reviewer: boolean): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    skillWaiting("waits", reviewer),
    skillWaiting("waits-too", reviewer),
  ];
  endWait(shell, "refused", "declined");
  endWait(shell, "replaced", null);
  return shell;
}

describe("what a skills line says", () => {
  const updated = change({ skillId: "notes" });

  it.each<readonly [string, readonly ToolCallSkillChange[]]>([
    ["Created notes", [change({ skillId: "notes", operation: "create" })]],
    ["Updated notes", [updated]],
    [
      "Updated notes 14 times",
      Array.from({ length: 14 }, (_, index) =>
        change({ skillId: "notes", version: `v${String(index)}` }),
      ),
    ],
    [
      "Removed notes",
      [updated, change({ skillId: "notes", operation: "delete" })],
    ],
    ["Proposed a change to waits · Review", [proposal("waits")]],
    ["Proposed a change to refused · declined", [proposal("refused")]],
    [
      "Updated waits, proposed another change · Review",
      [change({ skillId: "waits" }), proposal("waits")],
    ],
    [
      "Updated refused, proposed another change · declined",
      [change({ skillId: "refused" }), proposal("refused")],
    ],
    [
      "Created 1 skill, updated 2, removed 1, 1 proposed, 2 waiting for approval, 1 declined · Review",
      [
        change({ skillId: "guide", operation: "create" }),
        change({ skillId: "guide", version: "guide-v3" }),
        updated,
        change({ skillId: "notes", version: "notes-v3" }),
        change({ skillId: "drafts" }),
        change({ skillId: "old", operation: "delete" }),
        ...["replaced", "waits", "waits-too", "refused"].map(proposal),
      ],
    ],
    ["Updated 2 skills", [updated, change({ skillId: "drafts" })]],
    [
      "Updated 1 skill, 1 waiting for approval · Review",
      [change({ skillId: "waits" }), proposal("waits"), updated],
    ],
    [
      "Proposed changes to 3 skills, 2 waiting for approval, 1 declined · Review",
      ["waits", "waits-too", "refused"].map(proposal),
    ],
  ])("%s", async (words, changes) => {
    mountInChat(storeWithProposals(true), line("line", changes));

    await waitFor(() => expect(saidBy(region("line"))).toBe(words));
  });

  const proposed = cardOf("traycer_save_skill", proposal("notes"));

  it.each<readonly [string, readonly ToolSegment[], Settling, string]>([
    [
      "accepts its own proposal",
      [proposed, settling("notes")],
      "accepted",
      "Updated notes",
    ],
    [
      "declines its own proposal",
      [proposed, settling("notes")],
      "declined",
      "Proposed a change to notes · declined",
    ],
    [
      "settles its own proposal on something else",
      [proposed, settling("notes")],
      "merged",
      "Updated notes",
    ],
    [
      "accepts for the other environments what is live in its own",
      [
        cardOf("traycer_save_skill", { ...proposal("notes"), waiting: false }),
        settling("notes"),
      ],
      "accepted",
      "Updated notes",
    ],
    [
      "accepts a proposal made elsewhere",
      [settling("notes")],
      "accepted",
      "Updated notes",
    ],
    [
      "declines a proposal made elsewhere",
      [settling("notes")],
      "declined",
      "Declined a change to notes",
    ],
  ])(
    "says what came of the proposal when the bot %s",
    async (_what, cards, as, words) => {
      const shell = new SkillStoreShell();
      settleInStore(shell, "notes", as);
      const harness = mountInChat(shell, lineOf("line", drawnTurn(cards)));

      await whenHistoryDrawn(shell, harness);
      expect(saidBy(region("line"))).toBe(words);
    },
  );

  it("counts the proposals the bot declined apart from the skills it updated", async () => {
    const shell = new SkillStoreShell();
    for (const skillId of ["notes", "drafts"])
      settleInStore(shell, skillId, "declined");
    mountInChat(
      shell,
      lineOf(
        "line",
        drawnTurn([
          settling("notes"),
          settling("drafts"),
          cardOf("traycer_save_skill", change({ skillId: "guide" })),
        ]),
      ),
    );

    await waitFor(() =>
      expect(saidBy(region("line"))).toBe(
        "Updated 1 skill, declined changes to 2",
      ),
    );
  });

  it("claims nothing of what the bot settled until History answers", async () => {
    const shell = new SkillStoreShell();
    settleInStore(shell, "notes", "declined");
    const release = shell.hold("history");
    // A decline of a skill that was never shared is stamped as a removal.
    const declined = cardOf(
      "traycer_reconcile_skill",
      change({
        skillId: "notes",
        operation: "delete",
        version: "notes-settled",
      }),
    );
    mountInChat(
      shell,
      <>
        {lineOf("alone", drawnTurn([declined]))}
        {lineOf("with its proposal", drawnTurn([proposed, declined]))}
      </>,
    );
    await waitFor(() => expect(shell.callsTo("history")).not.toHaveLength(0));

    expect(saidBy(region("alone"))).toBe("Reviewed a change to notes");
    expect(saidBy(region("with its proposal"))).toBe(
      "Proposed a change to notes",
    );

    release();
    await waitFor(() =>
      expect(saidBy(region("alone"))).toBe("Declined a change to notes"),
    );
  });

  it("reads History again for a later decision on a skill whose History it has read", async () => {
    const shell = new SkillStoreShell();
    settleInStore(shell, "notes", "accepted");
    const harness = prepareHarness(shell);
    const chat = (cards: readonly ToolSegment[]): ReactNode => (
      <harness.Wrapper>{lineOf("line", drawnTurn(cards))}</harness.Wrapper>
    );
    const first = [proposed, settling("notes")];
    const view = render(chat(first));
    await waitFor(() => expect(shell.callsTo("history")).not.toHaveLength(0));
    await waitFor(() => expect(saidBy(region("line"))).toBe("Updated notes"));

    shell.histories.get("notes")?.push(...LATER_DECISION.history);
    view.rerender(chat([...first, ...LATER_DECISION.cards]));

    await waitFor(() =>
      expect(saidBy(region("line"))).toBe("Updated notes 2 times"),
    );
  });

  it.each([
    ["says it", "Updated notes 2 times"],
    ["lacks it too", "Updated notes, proposed another change"],
  ])(
    "asks History once more for a decision made while it was being read, whether the second answer %s",
    async (secondAnswer, words) => {
      const shell = new SkillStoreShell();
      settleInStore(shell, "notes", "accepted");
      const releaseFirst = shell.hold("history");
      const harness = prepareHarness(shell);
      const chat = (cards: readonly ToolSegment[]): ReactNode => (
        <harness.Wrapper>{lineOf("line", drawnTurn(cards))}</harness.Wrapper>
      );
      const first = [proposed, settling("notes")];
      const view = render(chat(first));
      await waitFor(() => expect(shell.callsTo("history")).toHaveLength(1));

      view.rerender(chat([...first, ...LATER_DECISION.cards]));
      releaseFirst();
      const releaseSecond = shell.hold("history");
      await waitFor(() => expect(shell.callsTo("history")).toHaveLength(2));
      if (secondAnswer === "says it")
        shell.histories.get("notes")?.push(...LATER_DECISION.history);
      releaseSecond();

      await whenHistoryDrawn(shell, harness);
      expect(saidBy(region("line"))).toBe(words);
      expect(shell.callsTo("history")).toHaveLength(2);
    },
  );

  it("does not count a removal the bot took back as an update", () => {
    mountInChat(
      new SkillStoreShell(),
      lineOf(
        "line",
        drawnTurn([
          cardOf(
            "traycer_delete_skill",
            change({ skillId: "notes", operation: "delete" }),
          ),
          cardOf(
            "traycer_restore_skill",
            change({ skillId: "notes", version: "notes-v3" }),
          ),
        ]),
      ),
    );

    expect(saidBy(region("line"))).toBe("Updated notes");
  });

  it("says that a change waits only once the store does", async () => {
    const shell = storeWithProposals(true);
    const release = shell.hold("list");
    mountInChat(
      shell,
      <>
        {line("one", [proposal("waits")])}
        {line("several", [proposal("waits"), proposal("waits-too")])}
      </>,
    );
    await waitFor(() => expect(shell.callsTo("list")).not.toHaveLength(0));

    expect(saidBy(region("one"))).toBe("Proposed a change to waits");
    expect(saidBy(region("several"))).toBe("Proposed changes to 2 skills");

    release();
    await waitFor(() =>
      expect(saidBy(region("several"))).toBe(
        "Proposed changes to 2 skills, 2 waiting for approval · Review",
      ),
    );
  });

  it("goes on saying what the store said when it scrolls away and back, while the list is read again", async () => {
    const shell = storeWithProposals(true);
    const harness = prepareHarness(shell);
    const chat = (scrolledAway: boolean): ReactNode => (
      <harness.Wrapper>
        <BellKeepingLists environmentIds={[TEAM_ENVIRONMENT]} />
        {scrolledAway ? null : line("line", [proposal("waits")])}
      </harness.Wrapper>
    );
    const view = render(chat(false));
    await within(region("line")).findByRole("button", { name: "Review" });
    view.rerender(chat(true));
    const listsRead = shell.callsTo("list").length;
    const release = shell.hold("list");

    view.rerender(chat(false));

    await waitFor(() =>
      expect(shell.callsTo("list").length).toBeGreaterThan(listsRead),
    );
    expect(saidBy(region("line"))).toBe("Proposed a change to waits · Review");
    release();
  });

  it("asks the store for a change that joins it on screen", async () => {
    const shell = storeWithProposals(true);
    shell.skills = [skillWaiting("waits", true)];
    const harness = prepareHarness(shell);
    const chat = (skillIds: readonly string[]): ReactNode => (
      <harness.Wrapper>{line("line", skillIds.map(proposal))}</harness.Wrapper>
    );
    const view = render(chat(["waits"]));
    await within(region("line")).findByRole("button", { name: "Review" });

    shell.skills = ["waits", "waits-too"].map((id) => skillWaiting(id, true));
    view.rerender(chat(["waits", "waits-too"]));

    await waitFor(() =>
      expect(saidBy(region("line"))).toBe(
        "Proposed changes to 2 skills, 2 waiting for approval · Review",
      ),
    );
  });

  it("reads History again at a window focus only for a proposal nobody decided", async () => {
    const shell = storeWithProposals(true);
    const harness = mountInChat(
      shell,
      <>
        {line("decided", [proposal("refused")])}
        {line("undecided", [proposal("replaced")])}
      </>,
    );
    const said = () => [region("decided"), region("undecided")].map(saidBy);
    const words = [
      "Proposed a change to refused · declined",
      "Proposed a change to replaced",
    ];
    await waitFor(() => expect(said()).toEqual(words));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    const readBefore = shell.calls.length;

    fireEvent.focus(window);

    // Both lines hear the same focus, so the decided one had its chance too.
    await waitFor(() =>
      expect(
        shell.calls
          .slice(readBefore)
          .map(({ route, body }) => [route, body.skillId]),
      ).toEqual([
        ["list", undefined],
        ["history", "replaced"],
      ]),
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(shell.calls).toHaveLength(readBefore + 2);
    expect(said()).toEqual(words);
  });

  it.each([
    ["Accept", "accepted", "Updated waits", "Updated 2 skills"],
    [
      "Decline",
      "declined",
      "Proposed a change to waits · declined",
      "Updated 1 skill, 1 declined",
    ],
  ] as const)(
    "changes by itself on an admin's %s",
    async (press, decided, one, several) => {
      const user = userEvent.setup();
      const shell = storeWithProposals(true);
      shell.addVersion("waits-v1", { "SKILL.md": "now\n" }, {});
      shell.addVersion("waits-proposed", { "SKILL.md": "proposed\n" }, {});
      shell.onWrite = () => {
        shell.skills = [listedSkill({ skillId: "waits" })];
        endWait(shell, "waits", decided);
        return {
          status: 200,
          body: { outcome: "live", skillId: "waits", version: "waits-v3" },
        };
      };
      mountSkillsPageBesideChat(
        shell,
        "admin",
        <>
          {line("one", [proposal("waits")])}
          {line("several", [change({ skillId: "drafts" }), proposal("waits")])}
        </>,
      );
      // Held from here: the open review hides the chat behind it from roles.
      const lines = [region("one"), region("several")];
      await screen.findByRole("table", { name: "Skills" });
      await user.click(
        await within(lines[0]).findByRole("button", { name: "Review" }),
      );
      const review = await screen.findByRole("dialog", { name: "waits" });

      await user.click(
        await within(review).findByRole("button", { name: press }),
      );

      await waitFor(() => expect(lines.map(saidBy)).toEqual([one, several]));
    },
  );
});

describe("what a press on a skills line opens", () => {
  it("opens the one skill it names at its latest change in the run, with the keyboard too", async () => {
    const user = userEvent.setup();
    mountInChat(
      new SkillStoreShell(),
      line("line", [
        change({ skillId: "notes" }),
        change({ skillId: "notes", version: "notes-v3" }),
      ]),
    );
    const open = await screen.findByRole("button", { name: "Open notes" });

    await user.tab();
    expect(document.activeElement).toBe(open);
    await user.keyboard("{Enter}");

    expectAsked(TEAM_ENVIRONMENT, "notes", {
      kind: "history",
      version: "notes-v3",
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the review of a single proposal from Review", async () => {
    const user = userEvent.setup();
    mountInChat(storeWithProposals(true), line("line", [proposal("waits")]));

    await user.click(await screen.findByRole("button", { name: "Review" }));

    expectAsked(TEAM_ENVIRONMENT, "waits", {
      kind: "review",
      version: "waits-proposed",
    });
  });
});

describe("the menu of a skills line that counts several", () => {
  const RUN = [
    proposal("waits"),
    change({ skillId: "notes" }),
    proposal("refused"),
    proposal("waits-too"),
    change({ skillId: "guide", operation: "create" }),
    change({ skillId: "notes", version: "notes-v3" }),
  ];
  const ALL_ANSWERED =
    "Created 1 skill, updated 1, 2 waiting for approval, 1 declined";

  /** Mounts the line of `RUN` and waits until it says all the store knows. */
  async function mountRun(shell: SkillStoreShell, ending: string) {
    const harness = mountInChat(shell, line("line", RUN));
    await waitFor(() =>
      expect(saidBy(region("line"))).toBe(`${ALL_ANSWERED}${ending}`),
    );
    return harness;
  }

  function entry(skillId: string): HTMLElement {
    const found = screen
      .getAllByRole("menuitem")
      .find((item) => within(item).queryByText(skillId) !== null);
    if (found === undefined) throw new Error(`no entry for ${skillId}`);
    return found;
  }

  /** The skills `part` of the menu lists, top to bottom, and those with a Review. */
  function listed(part: HTMLElement) {
    const skills = ["waits", "notes", "refused", "waits-too", "guide"];
    const items = within(part).getAllByRole("menuitem");
    const named = (item: HTMLElement): string | undefined =>
      skills.find((skillId) => within(item).queryByText(skillId) !== null);
    return {
      skills: items.map(named),
      reviewable: items
        .filter((item) => within(item).queryByText("Review") !== null)
        .map(named),
    };
  }

  function lineButton(): HTMLElement {
    return within(region("line")).getByRole("button", {
      name: "Show these 5 skills",
      hidden: true,
    });
  }

  it("lists each skill once, those that wait first under their heading, each with its own Review", async () => {
    const user = userEvent.setup();
    await mountRun(storeWithProposals(true), " · Review");

    await user.click(lineButton());

    const menu = listed(screen.getByRole("menu"));
    expect(menu.skills.toSorted()).toEqual([
      "guide",
      "notes",
      "refused",
      "waits",
      "waits-too",
    ]);
    const group = screen
      .getByText("Waiting for approval")
      .closest<HTMLElement>('[role="group"]');
    if (group === null) throw new Error("the heading stands over no group");
    const waiting = listed(group).skills;
    expect(waiting.toSorted()).toEqual(["waits", "waits-too"]);
    expect(menu.skills.slice(0, 2)).toEqual(waiting);
    expect(menu.reviewable).toEqual(waiting);
  });

  it.each([
    ["waits-too", { kind: "review", version: "waits-too-proposed" }],
    ["notes", { kind: "history", version: "notes-v3" }],
  ])("opens %s at its latest change", async (skillId, opens) => {
    const user = userEvent.setup();
    await mountRun(storeWithProposals(true), " · Review");
    await user.click(lineButton());

    await user.click(entry(skillId));

    expectAsked(TEAM_ENVIRONMENT, skillId, opens);
  });

  it("opens from Review as from the line, and gives the keyboard back to the line", async () => {
    const user = userEvent.setup();
    await mountRun(storeWithProposals(true), " · Review");
    const button = lineButton();

    await user.tab();
    expect(document.activeElement).toBe(button);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(screen.queryByRole("menu")).toBeNull();

    await user.tab();
    expect(document.activeElement?.textContent).toBe("Review");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeTruthy();
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens an entry with the keyboard", async () => {
    const user = userEvent.setup();
    await mountRun(storeWithProposals(true), " · Review");
    await user.tab();
    await user.keyboard("{Enter}");
    const [first, second] = listed(screen.getByRole("menu")).skills.map(String);
    await waitFor(() => expect(document.activeElement).toBe(entry(first)));
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement).toBe(entry(second)));

    await user.keyboard("{Enter}");

    expectAsked(TEAM_ENVIRONMENT, second, {
      kind: "review",
      version: `${second}-proposed`,
    });
  });

  it("keeps its entries where they are when one is decided while it is open", async () => {
    const user = userEvent.setup();
    const shell = storeWithProposals(true);
    const harness = await mountRun(shell, " · Review");
    await user.click(lineButton());
    const menu = screen.getByRole("menu");
    const before = listed(menu).skills;
    const [first, second] = before.map(String);

    shell.skills = [skillWaiting(second, true)];
    endWait(shell, first, "accepted");
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, TEAM_ENVIRONMENT),
      }),
    );

    await waitFor(() => expect(listed(menu).reviewable).toEqual([second]));
    expect(listed(menu).skills).toEqual(before);
  });

  it("puts the skills that come while it is open last, in the order they come", async () => {
    const user = userEvent.setup();
    const harness = prepareHarness(storeWithProposals(true));
    const chat = (arrived: readonly string[]): ReactNode => (
      <harness.Wrapper>
        {line("line", [
          proposal("waits"),
          ...["notes", ...arrived].map((skillId) => change({ skillId })),
        ])}
      </harness.Wrapper>
    );
    const view = render(chat([]));
    await within(region("line")).findByRole("button", { name: "Review" });
    await user.click(
      screen.getByRole("button", { name: "Show these 2 skills" }),
    );
    const menu = screen.getByRole("menu");
    expect(listed(menu).skills).toEqual(["waits", "notes"]);

    view.rerender(chat(["guide"]));
    expect(listed(menu).skills).toEqual(["waits", "notes", "guide"]);

    view.rerender(chat(["guide", "refused", "waits-too"]));
    expect(listed(menu).skills).toEqual([
      "waits",
      "notes",
      "guide",
      "refused",
      "waits-too",
    ]);
  });

  it("says of a skill the store answers about while the menu is open that it waits", async () => {
    const user = userEvent.setup();
    const shell = storeWithProposals(false);
    const release = shell.hold("list");
    renderAfterEnvironmentsRead(
      prepareHarness(shell),
      line("line", ["waits", "waits-too"].map(proposal)),
      {},
    );
    await user.click(
      await screen.findByRole("button", { name: "Show these 2 skills" }),
    );
    expect(within(entry("waits")).queryByText("Waiting")).toBeNull();

    release();

    expect(await within(entry("waits")).findByText("Waiting")).toBeTruthy();
    expect(within(entry("waits-too")).getByText("Waiting")).toBeTruthy();
  });

  it("lets a teammate open the team's skill of another person's run, and not the one of that person's Personal", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [skillWaiting("waits", true)];
    renderAfterEnvironmentsRead(
      prepareHarness(shell),
      line(
        "line",
        [change({ skillId: "notes" }), proposal("waits")].map((made) => ({
          ...made,
          environmentId: OTHER_PERSONS_ENVIRONMENT,
        })),
      ),
      { [TEAM_ENVIRONMENT]: shell.skills },
    );
    await screen.findByRole("button", { name: "Review" });
    await user.click(
      screen.getByRole("button", { name: "Show these 2 skills" }),
    );

    expect(entry("notes").getAttribute("aria-disabled")).toBe("true");
    await user.click(entry("waits"));
    expectAsked(TEAM_ENVIRONMENT, "waits", {
      kind: "review",
      version: "waits-proposed",
    });
  });

  it("offers a member no Review, on the line or in the menu, and still says how many wait", async () => {
    const user = userEvent.setup();
    await mountRun(storeWithProposals(false), "");

    await user.click(lineButton());

    expect(screen.getByText("Waiting for approval")).toBeTruthy();
    expect(screen.queryByText("Review")).toBeNull();
    await user.click(entry("waits"));
    expectAsked(TEAM_ENVIRONMENT, "waits", {
      kind: "review",
      version: "waits-proposed",
    });
  });
});

describe("find on a skills line", () => {
  let forceOpen: ForceOpen;

  const saved = (made: ToolCallSkillChange): ToolSegment =>
    cardOf("traycer_save_skill", made);

  /** The line of `cards` in a chat with find, once it says `words`. */
  async function lineWithFind(cards: readonly ToolSegment[], words: string) {
    // jsdom has no CSS Custom Highlight API, without which nothing is painted.
    vi.stubGlobal("CSS", { highlights: new Map() });
    vi.stubGlobal("Highlight", class {});
    const turn = drawnTurn(cards);
    mountInChat(
      storeWithProposals(true),
      <ChatExpansionTestProviders tileInstanceId="tile">
        <ForceOpenHandle
          onReady={(next) => {
            forceOpen = next;
          }}
        />
        {lineOf("line", turn)}
      </ChatExpansionTestProviders>,
    );
    await waitFor(() => expect(saidBy(region("line"))).toBe(words));

    const { units } = buildChatFindRows(turn, "tile", new Set(), {
      ...PLAIN_FIND_RENDERING,
      isBotConversationRow: () => true,
    })[0];
    expect(units).toHaveLength(1);
    return units[0];
  }

  const drawnUnits = () =>
    region("line").querySelectorAll<HTMLElement>("[data-chat-find-unit]");

  /** Whether `query` is lit in the one element find can land in. */
  function lands(unitId: string, query: string): boolean {
    expect(drawnUnits()).toHaveLength(1);
    const [element] = drawnUnits();
    expect(element.dataset.chatFindUnit).toBe(unitId);
    return new ChatFindHighlighter().paint({
      root: element,
      query,
      matchCase: false,
      activeMatchIndex: 0,
      scrollActiveIntoView: false,
    });
  }

  it("shows the names a line only counts while a match is on them", async () => {
    const unit = await lineWithFind(
      [saved(change({ skillId: "notes" })), saved(proposal("waits"))],
      "Updated 1 skill, 1 waiting for approval · Review",
    );
    const force = (open: boolean): void => {
      act(() => {
        for (const key of unit.owningChain) forceOpen(key, open);
      });
    };
    const expectNoNames = (): void => {
      expect(drawnUnits()).toHaveLength(0);
      expect(region("line").textContent).not.toContain("notes");
      expect(region("line").textContent).not.toContain("waits");
    };
    expectNoNames();

    force(true);
    for (const [query, matches] of [
      ["notes", 1],
      ["waits", 1],
      ["updated", 0],
      ["1 skill", 0],
      ["waiting for approval", 0],
    ] as const) {
      const counted = findTextMatches(unit.text, query, false).length;
      expect([query, counted]).toEqual([query, matches]);
      expect([query, lands(unit.unitId, query)]).toEqual([query, matches > 0]);
    }

    force(false);
    expectNoNames();
  });

  it("lands on the one skill a line names, in the line itself", async () => {
    const unit = await lineWithFind(
      [saved(change({ skillId: "notes" }))],
      "Updated notes",
    );

    expect(unit.text).toBe("notes");
    expect(unit.owningChain).toEqual([]);
    expect(lands(unit.unitId, "notes")).toBe(true);
    expect(lands(unit.unitId, "updated")).toBe(false);
  });

  it("names no worker where one made a change the line counts", async () => {
    const unit = await lineWithFind(
      [
        saved(change({ skillId: "notes" })),
        {
          ...saved(change({ skillId: "drafts" })),
          skillChangeBy: {
            chatId: "worker",
            name: "Reword steps",
            deleted: false,
          },
        },
      ],
      "Updated 2 skills",
    );
    act(() => {
      for (const key of unit.owningChain) forceOpen(key, true);
    });

    expectUnits([unit], { [unit.unitId]: "drafts\nnotes" }, ["Reword steps"]);
  });
});
