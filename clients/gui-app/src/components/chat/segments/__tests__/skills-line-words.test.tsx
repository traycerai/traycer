import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { expectUnits } from "@/components/chat/__tests__/chat-find-drawn-units";
import { PLAIN_FIND_RENDERING } from "@/components/chat/__tests__/chat-find-rendering-fixture";
import { buildChatFindRows } from "@/components/chat/chat-find";
import {
  byAgent,
  byPerson,
  historyVersion,
  listedSkill,
  SkillStoreShell,
  unmountSkillsPage,
  waitingChange,
  type Author,
  type HistoryVersion,
  type ListedSkill,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { CourierChatIdContext } from "@/components/courier/courier-thread-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import {
  change,
  mountInChat,
  OTHER_PERSONS_ENVIRONMENT,
  PERSONAL_ENVIRONMENT,
  prepareHarness,
  region,
  renderAfterEnvironmentsRead,
  saidBy,
  TEAM_ENVIRONMENT,
  whenHistoryDrawn,
} from "./skill-change-test-support";
import {
  cardOf,
  drawnTurn,
  endWait,
  line,
  lineOf,
  proposal,
  settleInStore,
  settling,
} from "./skills-line-test-support";

afterEach(unmountSkillsPage);

const ADMIN = byPerson("Dana");

const saved = (skillId: string): ToolSegment =>
  cardOf("traycer_save_skill", change({ skillId }));

/** A bot, as History names it for what its own chat did. */
function botOf(chatId: string, name: string): Author {
  return byAgent({
    kind: "bot",
    chatId,
    botChatId: chatId,
    name,
    botName: name,
  });
}

/** The bot whose conversation these lines are in, and one of another environment. */
const SCRIBE = botOf("chat-scribe", "Scribe");
const SCOUT = botOf("chat-scout", "Scout");

/** A change to `notes` that waited, with what the settling that ended its wait decided. */
function proposed(
  version: string,
  by: Author,
  decided: "accepted" | "declined" | null,
): HistoryVersion {
  return historyVersion({ version, by, shared: false, decided });
}

/** An admin merged what waited: every wait ends undecided. */
const MERGE = historyVersion({ version: "notes-merged", by: ADMIN });

/** `by` settled what waited by accepting `took`, or by declining it all for `null`. */
function settledBy(
  by: Author,
  took: { readonly request: string; readonly by: Author } | null,
): HistoryVersion {
  return historyVersion({
    version: "notes-settled",
    by,
    settled:
      took === null
        ? { took: "nothing" }
        : { took: "request", ...took, reason: "Fine as it is." },
  });
}

/**
 * Records each different thing the line in the region `label` says from now on,
 * `null` for no line.
 */
function watch(label: string): readonly (string | null)[] {
  const line = region(label);
  const says = (): string | null =>
    line.childElementCount === 0 ? null : saidBy(line);
  const said = [says()];
  const observer = new MutationObserver(() => {
    const now = says();
    if (now !== said.at(-1)) said.push(now);
  });
  observer.observe(line, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  onTestFinished(() => observer.disconnect());
  return said;
}

/** The store of a team in which each of `skillIds` had a proposal that a newer one replaced. */
function storeWithReplaced(skillIds: readonly string[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = skillIds.map((skillId) =>
    listedSkill({
      skillId,
      waiting: [waitingChange({ version: `${skillId}-newer` })],
    }),
  );
  for (const skillId of skillIds) {
    endWait(shell, skillId, null);
    shell.histories
      .get(skillId)
      ?.push(proposed(`${skillId}-newer`, SCRIBE, null));
  }
  return shell;
}

/** Each skill of the menu the line opens, with what the menu says beside it. */
async function menuSays(): Promise<readonly string[]> {
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Show these 2 skills" }));
  return screen
    .getAllByRole("menuitem")
    .map((item) =>
      Array.from(item.children, (part) => part.textContent)
        .filter((part) => part !== "")
        .join(" "),
    )
    .toSorted();
}

describe("a proposal whose wait ended undecided", () => {
  it.each<readonly [string, readonly HistoryVersion[], string]>([
    [
      "a newer one took its place",
      [proposed("notes-newer", SCOUT, null)],
      "Proposed a change to notes · replaced",
    ],
    ["a merge ended it", [MERGE], "Proposed a change to notes"],
    [
      "a merge ended it and another environment's",
      [proposed("notes-newer", SCOUT, null), MERGE],
      "Proposed a change to notes",
    ],
    [
      "the bot had revised it before a merge",
      [proposed("notes-newer", SCRIBE, null), MERGE],
      "Proposed a change to notes · replaced",
    ],
    [
      "a merge ended it and the bot proposed again",
      [MERGE, proposed("notes-newer", SCRIBE, null)],
      "Proposed a change to notes",
    ],
    [
      "the one after it was accepted",
      [
        proposed("notes-newer", SCOUT, "accepted"),
        settledBy(ADMIN, { request: "notes-newer", by: SCOUT }),
      ],
      "Proposed a change to notes · replaced",
    ],
    [
      "the one after it was declined",
      [proposed("notes-newer", SCOUT, "declined"), settledBy(ADMIN, null)],
      "Proposed a change to notes · replaced",
    ],
  ])("where %s", async (_what, later, words) => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.histories.set("notes", [
      proposed("notes-proposed", SCRIBE, null),
      ...later,
    ]);
    const harness = mountInChat(shell, line("line", [proposal("notes")]));

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("line"))).toBe(words);
  });

  it("is not said to be declined after a merge, though the next one was", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.histories.set("notes", [
      proposed("notes-proposed", SCRIBE, null),
      MERGE,
      proposed("notes-proposed-2", SCRIBE, "declined"),
      settledBy(ADMIN, null),
    ]);
    const harness = mountInChat(
      shell,
      <>
        {line("first", [proposal("notes")])}
        {line("second", [
          { ...proposal("notes"), version: "notes-proposed-2" },
        ])}
      </>,
    );

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("first"))).toBe("Proposed a change to notes");
    expect(saidBy(region("second"))).toBe(
      "Proposed a change to notes · declined by an admin or editor",
    );
  });

  it("is only said to be proposed until History answers", async () => {
    const shell = storeWithReplaced(["notes"]);
    const release = shell.hold("history");
    mountInChat(shell, line("line", [proposal("notes")]));
    await waitFor(() => expect(shell.callsTo("history")).toHaveLength(1));
    expect(saidBy(region("line"))).toBe("Proposed a change to notes");

    release();

    await waitFor(() =>
      expect(saidBy(region("line"))).toBe(
        "Proposed a change to notes · replaced",
      ),
    );
  });

  describe("that an admin has accepted since the app read History, while another waited too", () => {
    const WAITS = "Proposed a change to notes · Review";
    const PLAIN = "Proposed a change to notes";
    const ACCEPTED = "Updated notes";

    /** Draws its line while both wait, with that History read, then has an admin accept it. */
    async function acceptedSince() {
      const shell = new SkillStoreShell();
      // The line of an older proposal has the app read History.
      const older = [
        proposed("notes-older", SCRIBE, "declined"),
        { ...settledBy(ADMIN, null), version: "notes-older-settled" },
      ];
      shell.skills = [
        listedSkill({
          skillId: "notes",
          waiting: ["notes-proposed", "notes-others"].map((version) =>
            waitingChange({ version }),
          ),
        }),
      ];
      shell.histories.set("notes", [
        ...older,
        proposed("notes-proposed", SCRIBE, null),
        proposed("notes-others", SCOUT, null),
      ]);
      const harness = mountInChat(
        shell,
        <>
          {line("older", [{ ...proposal("notes"), version: "notes-older" }])}
          {line("line", [proposal("notes")])}
        </>,
      );
      await whenHistoryDrawn(shell, harness);
      const said = watch("line");
      shell.skills = [listedSkill({ skillId: "notes" })];
      shell.histories.set("notes", [
        ...older,
        proposed("notes-proposed", SCRIBE, "accepted"),
        proposed("notes-others", SCOUT, "declined"),
        settledBy(ADMIN, { request: "notes-proposed", by: SCRIBE }),
      ]);
      return { shell, harness, said };
    }

    /** Comes back to the window, whose read of the list has History read again. */
    async function comeBack(shell: SkillStoreShell): Promise<void> {
      const readBefore = shell.callsTo("history").length;
      fireEvent.focus(window);
      await waitFor(() =>
        expect(shell.callsTo("history").length).toBeGreaterThan(readBefore),
      );
    }

    it("is never said to be replaced on the way to its accept", async () => {
      const { shell, said } = await acceptedSince();
      const release = shell.hold("history");
      await comeBack(shell);
      release();

      await waitFor(() => expect(said.at(-1)).toBe(ACCEPTED));
      expect(said).toEqual([WAITS, PLAIN, ACCEPTED]);
    });

    it("is not said to be replaced either while History cannot be read again", async () => {
      const { shell, harness, said } = await acceptedSince();
      shell.failing.set("history", { kind: "no_response" });
      await comeBack(shell);
      await whenHistoryDrawn(shell, harness);
      expect(said).toEqual([WAITS, PLAIN]);

      shell.failing.delete("history");
      await comeBack(shell);

      await waitFor(() => expect(said.at(-1)).toBe(ACCEPTED));
      expect(said).toEqual([WAITS, PLAIN, ACCEPTED]);
    });
  });

  it("is said to be replaced at once when its line scrolls away and back", async () => {
    const shell = storeWithReplaced(["notes"]);
    const harness = prepareHarness(shell);
    // Another line of the skill keeps what the app has read of it.
    const chat = (scrolledAway: boolean): ReactNode => (
      <harness.Wrapper>
        {line("stays", [proposal("notes")])}
        {scrolledAway ? null : line("scrolls", [proposal("notes")])}
      </harness.Wrapper>
    );
    const view = render(chat(false));
    await waitFor(() =>
      expect(saidBy(region("scrolls"))).toBe(
        "Proposed a change to notes · replaced",
      ),
    );
    view.rerender(chat(true));

    view.rerender(chat(false));
    const said = watch("scrolls");

    await whenHistoryDrawn(shell, harness);
    expect(said).toEqual(["Proposed a change to notes · replaced"]);
  });

  it("is not told beside what the bot did to the same skill", async () => {
    const shell = storeWithReplaced(["notes"]);
    const harness = mountInChat(
      shell,
      line("line", [change({ skillId: "notes" }), proposal("notes")]),
    );

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("line"))).toBe("Updated notes");
  });

  it.each<readonly [string, readonly ToolCallSkillChange[], readonly string[]]>(
    [
      [
        "Proposed changes to 2 skills · replaced",
        ["drafts", "notes"].map(proposal),
        ["drafts Replaced", "notes Replaced"],
      ],
      [
        "Updated 1 skill",
        [change({ skillId: "guide" }), proposal("notes")],
        ["guide Updated", "notes Replaced"],
      ],
    ],
  )("is in the menu of a line of several: %s", async (words, made, menu) => {
    const shell = storeWithReplaced(["drafts", "notes"]);
    const harness = mountInChat(shell, line("line", made));

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("line"))).toBe(words);
    expect(await menuSays()).toEqual(menu);
  });

  it.each<
    readonly [string, (shell: SkillStoreShell) => void, readonly string[]]
  >([
    [
      "Proposed a change to 1 skill, waiting for approval",
      (shell) => {
        shell.skills = [
          ...shell.skills,
          listedSkill({
            skillId: "drafts",
            reviewer: false,
            waiting: [waitingChange({ version: "drafts-proposed" })],
          }),
        ];
      },
      ["drafts", "notes Replaced"],
    ],
    [
      "Proposed a change to 1 skill, declined",
      (shell) => endWait(shell, "drafts", "declined"),
      ["drafts Declined", "notes Replaced"],
    ],
    [
      "Proposed a change to 1 skill",
      // Its wait is over, and nothing says how it ended.
      (shell) => endWait(shell, "drafts", null),
      ["drafts Proposed", "notes Replaced"],
    ],
  ])(
    "leaves a line of two to the other proposal: %s",
    async (words, standOther, menu) => {
      const shell = storeWithReplaced(["notes"]);
      standOther(shell);
      const harness = mountInChat(
        shell,
        line("line", ["drafts", "notes"].map(proposal)),
      );

      await whenHistoryDrawn(shell, harness);
      expect(saidBy(region("line"))).toBe(words);
      expect(await menuSays()).toEqual(menu);
    },
  );
});

describe("a proposal in one line with the bot's accept of another's", () => {
  it.each<readonly [string, readonly HistoryVersion[]]>([
    [
      "the other had taken its place",
      [proposed("notes-proposed", SCRIBE, null)],
    ],
    ["a merge had ended it", [proposed("notes-proposed", SCRIBE, null), MERGE]],
    [
      "that accept declines it",
      [proposed("notes-proposed", SCRIBE, "declined")],
    ],
    [
      "an admin had declined it",
      [
        proposed("notes-proposed", SCRIBE, "declined"),
        { ...settledBy(ADMIN, null), version: "notes-declined" },
      ],
    ],
  ])("leaves the line to the accept where %s", async (_what, itsHistory) => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.histories.set("notes", [
      ...itsHistory,
      proposed("notes-others", SCOUT, "accepted"),
      settledBy(SCRIBE, { request: "notes-others", by: SCOUT }),
    ]);
    const cards = [
      cardOf("traycer_save_skill", proposal("notes")),
      settling("notes"),
    ];
    const harness = mountInChat(
      shell,
      <>
        {lineOf("alone", drawnTurn(cards))}
        {lineOf("beside another skill", drawnTurn([saved("guide"), ...cards]))}
      </>,
    );

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("alone"))).toBe("Updated notes");
    expect(saidBy(region("beside another skill"))).toBe("Updated 2 skills");
  });
});

describe("who declined a proposal", () => {
  interface Declined {
    /** Whose the skill is; `null` once it is gone, or never was. */
    readonly owner: ListedSkill["owner"] | null;
    readonly made: Partial<ToolCallSkillChange>;
    readonly later: readonly HistoryVersion[];
    readonly by: string;
  }

  const TEAMS: ListedSkill["owner"] = { kind: "team", name: "Acme" };
  const OWN: ListedSkill["owner"] = { kind: "user", name: null };
  const IN_PERSONAL = { environmentId: PERSONAL_ENVIRONMENT };
  const BY_A_PERSON = [settledBy(ADMIN, null)];

  it.each<readonly [string, Declined]>([
    [
      "an admin, for a team's skill",
      {
        owner: TEAMS,
        made: {},
        later: BY_A_PERSON,
        by: " by an admin or editor",
      },
    ],
    [
      "the person, for their own",
      { owner: OWN, made: IN_PERSONAL, later: BY_A_PERSON, by: " by you" },
    ],
    [
      "an admin, for a team's skill proposed from a Personal",
      {
        owner: TEAMS,
        made: IN_PERSONAL,
        later: BY_A_PERSON,
        by: " by an admin or editor",
      },
    ],
    [
      "an admin, for a new skill of a team",
      {
        owner: null,
        made: { operation: "create" },
        later: BY_A_PERSON,
        by: " by an admin or editor",
      },
    ],
    [
      "the person, for a new skill of their own",
      {
        owner: null,
        made: { ...IN_PERSONAL, operation: "create" },
        later: BY_A_PERSON,
        by: " by you",
      },
    ],
    [
      "nobody certain, for a skill that is gone since",
      { owner: null, made: {}, later: BY_A_PERSON, by: "" },
    ],
    [
      "an admin who accepted another change instead",
      {
        owner: TEAMS,
        made: {},
        later: [settledBy(ADMIN, { request: "notes-other", by: SCOUT })],
        by: " by an admin or editor",
      },
    ],
    [
      "a bot, with a change that never waited in between",
      {
        owner: TEAMS,
        made: {},
        later: [
          historyVersion({ version: "notes-live", by: ADMIN }),
          settledBy(SCOUT, null),
        ],
        by: " by Scout",
      },
    ],
    [
      "an admin, before a bot settled the next one",
      {
        owner: TEAMS,
        made: {},
        later: [
          settledBy(ADMIN, null),
          proposed("notes-newer", SCRIBE, "declined"),
          { ...settledBy(SCOUT, null), version: "notes-settled-2" },
        ],
        by: " by an admin or editor",
      },
    ],
  ])("is %s", async (_who, { owner, made, later, by }) => {
    const shell = new SkillStoreShell();
    shell.skills =
      owner === null ? [] : [listedSkill({ skillId: "notes", owner })];
    shell.histories.set("notes", [
      proposed("notes-proposed", SCRIBE, "declined"),
      ...later,
    ]);
    const harness = mountInChat(
      shell,
      line("line", [{ ...proposal("notes"), ...made }]),
    );

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("line"))).toBe(
      `Proposed a change to notes · declined${by}`,
    );
  });

  /** The team's `notes`, whose proposal an admin declined. */
  function storeWithDeclined(): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.histories.set("notes", [
      proposed("notes-proposed", SCRIBE, "declined"),
      settledBy(ADMIN, null),
    ]);
    return shell;
  }

  it("is told beside what the bot did to the same skill", async () => {
    mountInChat(
      storeWithDeclined(),
      line("line", [change({ skillId: "notes" }), proposal("notes")]),
    );

    await waitFor(() =>
      expect(saidBy(region("line"))).toBe(
        "Updated notes, proposed another change · declined by an admin or editor",
      ),
    );
  });

  it("is left out where a line counts several skills", async () => {
    const shell = storeWithDeclined();
    const harness = mountInChat(
      shell,
      line("line", [change({ skillId: "guide" }), proposal("notes")]),
    );

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("line"))).toBe("Updated 1 skill, 1 declined");
    expect(await menuSays()).toEqual(["guide Updated", "notes Declined"]);
  });

  it("stays untold to a person whose list never places the change", async () => {
    const shell = storeWithDeclined();
    shell.skills = [listedSkill({ skillId: "notes", reviewer: false })];
    const harness = prepareHarness(shell);
    renderAfterEnvironmentsRead(
      harness,
      line("line", [
        { ...proposal("notes"), environmentId: OTHER_PERSONS_ENVIRONMENT },
      ]),
      { [TEAM_ENVIRONMENT]: shell.skills },
    );

    // It opens the skill once the person's list has been read.
    await screen.findByRole("button", { name: "Open notes" });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(saidBy(region("line"))).toBe("Proposed a change to notes");
  });
});

describe("a decision that History does not tell", () => {
  const REFUSED: SkillsRequestResult = {
    kind: "answered",
    status: 403,
    text: null,
  };

  it.each<readonly [string, SkillsRequestResult]>([
    ["was refused", REFUSED],
    ["failed", { kind: "no_response" }],
  ])("is claimed no further where the read %s", async (_how, answer) => {
    const shell = new SkillStoreShell();
    shell.failing.set("history", answer);
    const harness = mountInChat(
      shell,
      <>
        {lineOf("one", drawnTurn([settling("notes")]))}
        {lineOf("two", drawnTurn([settling("notes"), settling("drafts")]))}
        {lineOf(
          "beside another change",
          drawnTurn([settling("notes"), settling("drafts"), saved("guide")]),
        )}
      </>,
    );

    await whenHistoryDrawn(shell, harness);
    expect(
      ["one", "two", "beside another change"].map((label) =>
        saidBy(region(label)),
      ),
    ).toEqual([
      "Decided on a change to notes",
      "Decided on changes to 2 skills",
      "Updated 1 skill, decided on changes to 2",
    ]);
    expect(await menuSays()).toEqual(["drafts Decided", "notes Decided"]);
  });

  it("is claimed no further where the app holds History from before it and cannot read it again", async () => {
    const shell = new SkillStoreShell();
    endWait(shell, "notes", "declined");
    const harness = prepareHarness(shell);
    const chat = (decided: boolean): ReactNode => (
      <harness.Wrapper>
        {line("earlier", [proposal("notes")])}
        {decided ? lineOf("line", drawnTurn([settling("notes")])) : null}
      </harness.Wrapper>
    );
    const view = render(chat(false));
    await whenHistoryDrawn(shell, harness);

    shell.failing.set("history", { kind: "no_response" });
    view.rerender(chat(true));

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("line"))).toBe("Decided on a change to notes");
  });

  it("is told only once a second answer lacks it too", async () => {
    const shell = new SkillStoreShell();
    shell.histories.set("notes", [historyVersion({ version: "notes-v1" })]);
    const releaseFirst = shell.hold("history");
    const harness = mountInChat(
      shell,
      lineOf("line", drawnTurn([settling("notes")])),
    );
    await waitFor(() => expect(shell.callsTo("history")).toHaveLength(1));
    releaseFirst();
    const releaseSecond = shell.hold("history");
    await waitFor(() => expect(shell.callsTo("history")).toHaveLength(2));
    expect(region("line").childElementCount).toBe(0);

    releaseSecond();

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("line"))).toBe("Decided on a change to notes");
  });

  it("is told as it was once a later read answers", async () => {
    const shell = new SkillStoreShell();
    settleInStore(shell, "notes", "declined");
    shell.failing.set("history", REFUSED);
    mountInChat(shell, lineOf("line", drawnTurn([settling("notes")])));
    await waitFor(() =>
      expect(saidBy(region("line"))).toBe("Decided on a change to notes"),
    );

    shell.failing.delete("history");
    fireEvent.focus(window);

    await waitFor(() =>
      expect(saidBy(region("line"))).toBe("Declined a change to notes"),
    );
  });
});

describe("the bot's accept of its own proposal, made in an earlier turn", () => {
  /** The store once the bot has accepted its own proposal. */
  function storeWithAccepted(): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes" })];
    shell.histories.set("notes", [
      proposed("notes-proposed", SCRIBE, "accepted"),
      settledBy(SCRIBE, { request: "notes-proposed", by: SCRIBE }),
    ]);
    return shell;
  }

  /** The line of `turn` in the bot's own chat, once History has told of the accept. */
  async function drawAccept(turn: ReadonlyArray<ChatMessage>): Promise<void> {
    const shell = storeWithAccepted();
    const harness = mountInChat(
      shell,
      <CourierChatIdContext value="chat-scribe">
        {lineOf("line", turn)}
      </CourierChatIdContext>,
    );
    await whenHistoryDrawn(shell, harness);
  }

  it("says nothing either while the app starts and the sign-in is not verified yet", async () => {
    const harness = prepareHarness(storeWithAccepted());
    useAuthStore.setState({ status: "unverified" });
    render(
      <harness.Wrapper>
        <CourierChatIdContext value="chat-scribe">
          {line("proposal", [proposal("notes")])}
          {lineOf("accept", drawnTurn([settling("notes")]))}
        </CourierChatIdContext>
      </harness.Wrapper>,
    );
    const atProposal = watch("proposal");
    const atAccept = watch("accept");

    act(() => useAuthStore.setState({ status: "signed-in" }));

    await waitFor(() => expect(atProposal.at(-1)).toBe("Updated notes"));
    expect(atProposal).toEqual(["Proposed a change to notes", "Updated notes"]);
    expect(atAccept).toEqual([null]);
  });

  it("leaves the line to another change it was made beside", async () => {
    await drawAccept(drawnTurn([settling("notes"), saved("guide")]));

    expect(saidBy(region("line"))).toBe("Updated guide");
  });

  it("has no name for find to count", async () => {
    const turn = drawnTurn([settling("notes")]);
    await drawAccept(turn);

    expect(region("line").childElementCount).toBe(0);
    expect(namesCounted(turn)).toEqual([]);
  });
});

/** What find counts in `turn`, drawn or not. */
function unitsOf(turn: ReadonlyArray<ChatMessage>) {
  return buildChatFindRows(turn, "tile", new Set(), {
    ...PLAIN_FIND_RENDERING,
    isBotConversationRow: () => true,
  }).flatMap(({ units }) => units);
}

function namesCounted(turn: ReadonlyArray<ChatMessage>): readonly string[] {
  return unitsOf(turn)
    .map(({ text }) => text)
    .filter((text) => text !== "");
}

describe("a line that holds both the bot's proposal and its accept", () => {
  it("tells the accept to a person who is not in its environment and cannot decide on the skill", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "notes", reviewer: false })];
    shell.histories.set("notes", [
      proposed("notes-proposed", SCRIBE, "accepted"),
      settledBy(SCRIBE, { request: "notes-proposed", by: SCRIBE }),
    ]);
    const harness = prepareHarness(shell);
    renderAfterEnvironmentsRead(
      harness,
      lineOf(
        "line",
        drawnTurn(
          [
            ["traycer_save_skill", proposal("notes")] as const,
            [
              "traycer_reconcile_skill",
              change({ skillId: "notes", version: "notes-settled" }),
            ] as const,
          ].map(([toolName, made]) =>
            cardOf(toolName, {
              ...made,
              environmentId: OTHER_PERSONS_ENVIRONMENT,
            }),
          ),
        ),
      ),
      { [TEAM_ENVIRONMENT]: shell.skills },
    );

    await whenHistoryDrawn(shell, harness);
    expect(saidBy(region("line"))).toBe("Updated notes");
  });
});

describe("find on a decision", () => {
  it("counts the skill's name once the line is drawn, and none before", async () => {
    const shell = new SkillStoreShell();
    settleInStore(shell, "notes", "declined");
    const release = shell.hold("history");
    const turn = drawnTurn([settling("notes")]);
    expect(namesCounted(turn)).toEqual([]);
    mountInChat(shell, lineOf("line", turn));
    await waitFor(() => expect(shell.callsTo("history")).toHaveLength(1));
    expect(namesCounted(turn)).toEqual([]);

    release();

    await waitFor(() =>
      expect(saidBy(region("line"))).toBe("Declined a change to notes"),
    );
    const [unit] = unitsOf(turn);
    expectUnits(unitsOf(turn), { [unit.unitId]: "notes" }, ["Declined"]);
  });
});
