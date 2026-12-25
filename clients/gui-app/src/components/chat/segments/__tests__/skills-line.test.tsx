import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import { sendTool } from "@/components/chat/__tests__/chat-messages-old-history-helpers";
import { buildChatFindRows } from "@/components/chat/chat-find";
import { ChatFindHighlighter } from "@/components/chat/chat-find-highlighter";
import { CourierLine } from "@/components/courier/courier-line";
import { markCourierSkillChanges } from "@/components/courier/courier-skills";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import {
  historyVersion,
  listedSkill,
  mountSkillsPageBesideChat,
  SIGNED_IN_USER,
  SkillStoreShell,
  unmountSkillsPage,
  waitingChange,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import {
  change,
  expectAsked,
  mountInChat,
  region,
  saidBy,
  TEAM_ENVIRONMENT,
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

/** The bot view's line for `changes`, in a region named `label`. */
function line(
  label: string,
  changes: readonly ToolCallSkillChange[],
): ReactNode {
  return (
    <section aria-label={label}>
      <CourierLine
        item={markCourierSkillChanges({ id: `line-${label}` }, changes)}
      />
    </section>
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
      "Proposed changes to 3 skills, 2 waiting for approval, 1 declined · Review",
      ["waits", "waits-too", "refused"].map(proposal),
    ],
  ])("%s", async (words, changes) => {
    mountInChat(storeWithProposals(true), line("line", changes));

    await waitFor(() => expect(saidBy(region("line"))).toBe(words));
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
    expect(screen.queryByRole("menu")).toBeNull();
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
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(button);

    await user.tab();
    expect(document.activeElement?.textContent).toBe("Review");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("menu")).toBeTruthy();
    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(button);
  });

  it("opens an entry with the keyboard", async () => {
    const user = userEvent.setup();
    await mountRun(storeWithProposals(true), " · Review");
    await user.tab();
    await user.keyboard("{Enter}");
    const [first, second] = listed(screen.getByRole("menu")).skills.map(String);
    await waitFor(() => expect(document.activeElement).toBe(entry(first)));

    await user.keyboard("{ArrowDown}{Enter}");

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
  it("counts what the line says once the store has answered, and the skills it only counts, and lands on each", async () => {
    // jsdom has no CSS Custom Highlight API, without which nothing is painted.
    vi.stubGlobal("CSS", { highlights: new Map() });
    vi.stubGlobal("Highlight", class {});
    const messages = projectCourierTranscript({
      messages: [
        {
          ...makeMessage(1, "assistant"),
          segments: [change({ skillId: "notes" }), proposal("waits")].map(
            (skillChange) => ({
              ...sendTool(skillChange.skillId, ""),
              agentMessageSend: null,
              skillChange,
            }),
          ),
        },
      ],
      judgingApprovalIds: new Set(),
      exchangePeers: new Map(),
    });
    mountInChat(
      storeWithProposals(true),
      <section aria-label="line">
        <CourierLine item={messages[0].segments[0]} />
      </section>,
    );
    await waitFor(() =>
      expect(saidBy(region("line"))).toBe(
        "Updated 1 skill, 1 waiting for approval · Review",
      ),
    );

    const { units } = buildChatFindRows(messages, "tile", new Set(), {
      hideReasoning: false,
      queuePauseReasonProtocolSupported: null,
      splitLongTurns: true,
      drawnReplyQuote: null,
      isBotConversationRow: () => true,
    })[0];
    expect(units).toHaveLength(1);
    const unit = region("line").querySelector<HTMLElement>(
      `[data-chat-find-unit="${units[0].unitId}"]`,
    );
    if (unit === null) throw new Error("find has nowhere to land");
    const highlighter = new ChatFindHighlighter();
    const landsOn = (query: string, activeMatchIndex: number): boolean =>
      highlighter.paint({
        root: unit,
        query,
        matchCase: false,
        activeMatchIndex,
        scrollActiveIntoView: false,
      });
    for (const query of ["updated", "waiting for approval", "notes", "waits"]) {
      const counted = findTextMatches(units[0].text, query, false).length;
      expect([query, counted]).toEqual([query, 1]);
      expect([query, landsOn(query, 0)]).toEqual([query, true]);
    }
  });
});
