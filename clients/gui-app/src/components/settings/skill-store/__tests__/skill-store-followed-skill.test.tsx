import "../../../../../__tests__/test-browser-apis";
import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import type { OpenLink } from "@/lib/links/open-link";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  binOf,
  byAgent,
  byBot,
  byBotChat,
  bySource,
  byWorkerOf,
  chooseSkillMode,
  closeModeSelect,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  modeLabelOf,
  modeSelectOf,
  mountSkillsPage,
  openModeSelect,
  tooltipOf,
  unmountSkillsPage,
  type ListedSkill,
  type PullRequest,
  type RepositoryRow,
  PICKER_NAME,
  whoGetsItButtonName,
  turnable,
} from "./skill-store-test-support";

const linkOpen = vi.hoisted(() => ({
  openLink: vi.fn<OpenLink>(() => Promise.resolve()),
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => linkOpen.openLink,
}));

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

beforeEach(() => {
  linkOpen.openLink.mockClear();
});

afterEach(unmountSkillsPage);

const REPOSITORY = "acme/skills";
const MEMBER_TOOLTIP = "Only admins and editors change this.";

/** Each value of a followed skill's dropdown: its name, then its line. */
const AUTO_UPDATE = "Auto-updateAlways as on GitHub. Agents can't edit it.";
const PROPOSING =
  "Auto-update, agents open PRsAlways as on GitHub. Agents can suggest changes as pull requests.";
const PROPOSING_OFF = `Auto-update, agents open PRsTraycer can't open pull requests in ${REPOSITORY}.`;
const FROZEN = "FrozenStays as it is, whatever changes on GitHub.";

const MAY_PROPOSE: RepositoryRow[] = [
  { mayPropose: true, skills: [{ skillId: "deploy" }] },
];
const READ_ONLY: RepositoryRow[] = [
  { mayPropose: false, skills: [{ skillId: "deploy" }] },
];

/** A skill of a followed repository, in use at `deploy-v1`. */
function followedSkill(fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: "deploy",
    mode: "auto_update",
    source: {
      label: REPOSITORY,
      home: "git",
      refKind: "branch",
      ref: "main",
      commitSha: "4f2a9c1000000000000000000000000000000000",
      subpath: "",
      settled: "deploy-v1",
    },
    ...fields,
  });
}

function shellFollowing(
  skill: ListedSkill,
  repositories: RepositoryRow[],
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.reviewer = skill.reviewer;
  shell.repositories = repositories;
  shell.addVersion(
    "deploy-v0",
    { "SKILL.md": "# Earlier steps\n" },
    { name: "deploy" },
  );
  shell.addVersion(
    "deploy-v1",
    { "SKILL.md": "# Deploy steps\n" },
    { name: "deploy" },
  );
  shell.histories.set("deploy", [
    historyVersion({
      version: "deploy-v0",
      reason: `Added from ${REPOSITORY}`,
      by: bySource(REPOSITORY),
    }),
    historyVersion({
      version: "deploy-v1",
      reason: `Updated from ${REPOSITORY}`,
      by: bySource(REPOSITORY),
    }),
  ]);
  return shell;
}

async function openDeploy(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("deploy"));
  return screen.findByRole("dialog", { name: "deploy" });
}

/**
 * Waits for the dialog's dropdown to offer exactly `expected`, in order. Each
 * look opens and closes the list, so it must not look again at every change of
 * the page: it would never get to its time limit.
 */
async function expectOffered(
  dialog: HTMLElement,
  expected: readonly string[],
): Promise<void> {
  // An open list keeps the choices it opened with.
  await waitFor(
    () => {
      const offered = within(openModeSelect(dialog))
        .getAllByRole("option")
        .map((option) => option.textContent);
      closeModeSelect();
      expect(offered).toEqual(expected);
    },
    { container: document.createElement("div") },
  );
}

function appliesToOf(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: whoGetsItButtonName() });
}

/** Opens History and chooses the older version, which a changeable skill could restore. */
async function chooseOlderVersion(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<void> {
  await user.click(within(dialog).getByRole("tab", { name: "History" }));
  await user.click(
    await within(dialog).findByRole("button", { name: /Added from/ }),
  );
  await within(dialog).findByText("This version");
}

describe("a followed skill's setting", () => {
  it("offers Auto-update, Auto-update with agents proposing and Frozen, each with its line, where Traycer may raise pull requests in its repository", async () => {
    const shell = shellFollowing(followedSkill({}), MAY_PROPOSE);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openDeploy(user);

    expect(modeLabelOf(dialog)).toBe("Auto-update");
    await expectOffered(dialog, [AUTO_UPDATE, PROPOSING, FROZEN]);
  });

  it.each([
    { case: "Traycer may only read the repository", repositories: READ_ONLY },
    {
      case: "only another repository may be written to",
      repositories: [
        { mayPropose: true, skills: [{ skillId: "other" }] },
        ...READ_ONLY,
      ],
    },
  ])(
    "has agents proposing off, saying why, where $case",
    async ({ repositories }) => {
      const shell = shellFollowing(followedSkill({}), repositories);
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await openDeploy(user);
      await waitFor(() =>
        expect(shell.callsTo("repository/list").length).toBeGreaterThan(0),
      );
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

      await expectOffered(dialog, [AUTO_UPDATE, PROPOSING_OFF, FROZEN]);
      expect(
        within(openModeSelect(dialog))
          .getByRole("option", { name: /^Auto-update, agents open PRs/ })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    },
  );

  it("offers two values while whether Traycer may propose is not read yet, keeps to them in an open list, and offers proposing in the next", async () => {
    const shell = shellFollowing(followedSkill({}), MAY_PROPOSE);
    const release = shell.hold("repository/list");
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openDeploy(user);
    const openList = openModeSelect(dialog);
    release();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(
      within(openList)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([AUTO_UPDATE, FROZEN]);
    closeModeSelect();

    await expectOffered(dialog, [AUTO_UPDATE, PROPOSING, FROZEN]);
  });

  it("turns proposing off in an open list once Traycer may no longer write to the repository", async () => {
    const shell = shellFollowing(followedSkill({}), MAY_PROPOSE);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const dialog = await openDeploy(userEvent.setup());
    await expectOffered(dialog, [AUTO_UPDATE, PROPOSING, FROZEN]);
    const proposing = within(openModeSelect(dialog)).getByRole("option", {
      name: /^Auto-update, agents open PRs/,
    });

    shell.repositories = READ_ONLY;
    await act(() => harness.queryClient.invalidateQueries());

    await waitFor(() =>
      expect(proposing.getAttribute("aria-disabled")).toBe("true"),
    );
  });

  it("offers two values where the repositories could not be read", async () => {
    const shell = shellFollowing(followedSkill({}), MAY_PROPOSE);
    shell.failing.set("repository/list", { kind: "no_response" });
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openDeploy(user);
    await waitFor(() =>
      expect(shell.callsTo("repository/list").length).toBeGreaterThan(0),
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    await expectOffered(dialog, [AUTO_UPDATE, FROZEN]);
  });

  it.each([
    { case: "Traycer may no longer write there", failed: false },
    { case: "the repositories could not be read", failed: true },
  ])(
    "keeps agents proposing chosen, and offered, where $case",
    async ({ failed }) => {
      const shell = shellFollowing(
        followedSkill({ agentsPropose: true }),
        READ_ONLY,
      );
      if (failed) shell.failing.set("repository/list", { kind: "no_response" });
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const dialog = await openDeploy(user);
      await waitFor(() =>
        expect(shell.callsTo("repository/list").length).toBeGreaterThan(0),
      );
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

      expect(modeLabelOf(dialog)).toBe("Auto-update, agents open PRs");
      await expectOffered(dialog, [AUTO_UPDATE, PROPOSING, FROZEN]);
    },
  );

  it("switches between Auto-update, agents proposing and Frozen, each taking effect and named in its notice", async () => {
    const shell = shellFollowing(followedSkill({}), MAY_PROPOSE);
    shell.onWrite = (operation) => {
      const mode = operation.mode === "frozen" ? "frozen" : "auto_update";
      shell.skills = [
        followedSkill({
          mode,
          agentsPropose: operation.agentsPropose === true,
        }),
      ];
      return answered({
        outcome: "mode_set",
        skillId: "deploy",
        mode,
        held: [],
        released: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openDeploy(user);
    await expectOffered(dialog, [AUTO_UPDATE, PROPOSING, FROZEN]);

    chooseSkillMode(dialog, "auto_update_proposing");
    await findNotice("Set to Auto-update, agents open PRs.");
    await waitFor(() =>
      expect(modeLabelOf(dialog)).toBe("Auto-update, agents open PRs"),
    );

    chooseSkillMode(dialog, "auto_update");
    await findNotice("Set to Auto-update.");
    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Auto-update"));

    chooseSkillMode(dialog, "frozen");
    await findNotice("Set to Frozen.");
    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Frozen"));

    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "deploy",
        mode: "auto_update",
        agentsPropose: true,
        reason: "Set to Auto-update, agents open PRs",
      },
      {
        kind: "set_mode",
        skillId: "deploy",
        mode: "auto_update",
        reason: "Set to Auto-update",
      },
      {
        kind: "set_mode",
        skillId: "deploy",
        mode: "frozen",
        reason: "Set to Frozen",
      },
    ]);
  });
});

/** Its bin is off, and says where the skill can be deleted. */
async function expectBinKept(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<void> {
  const bin = binOf(dialog, "deploy");
  expect(await tooltipOf(bin)).toBe(
    `Comes from ${REPOSITORY}. Turn it off here, or delete it there.`,
  );
  await user.click(bin);
  expect(screen.queryByRole("dialog", { name: "Delete deploy?" })).toBeNull();
}

/** Why the greyed "Restore this version" is off. */
async function restoreReason(dialog: HTMLElement): Promise<string> {
  const restore = await within(dialog).findByRole("button", {
    name: "Restore this version",
  });
  expect(restore.getAttribute("aria-disabled")).toBe("true");
  return tooltipOf(restore);
}

describe("what an admin and a member may do with a followed skill", () => {
  it("lets an admin set who gets it and turn it off, with its bin off, saying why, and Restore this version greyed with why", async () => {
    mountSkillsPage(
      shellFollowing(turnable(followedSkill({}), true), MAY_PROPOSE),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const dialog = await openDeploy(user);

    expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(false);
    await expectBinKept(user, dialog);
    const onOff = within(dialog).getByRole("switch", { name: "deploy" });
    expect(await tooltipOf(onOff)).toBe("On. Agents use it.");
    expect(onOff.getAttribute("aria-disabled")).toBeNull();
    const appliesTo = appliesToOf(dialog);
    expect(appliesTo.hasAttribute("disabled")).toBe(false);
    expect(appliesTo.getAttribute("aria-disabled")).toBeNull();
    await user.click(appliesTo);
    await screen.findByRole("dialog", { name: PICKER_NAME });
    await user.keyboard("{Escape}");

    await chooseOlderVersion(user, dialog);
    expect(await restoreReason(dialog)).toBe(
      `Its text comes from ${REPOSITORY}. Restore it there.`,
    );
  });

  it("says of one that is Frozen too that its repository restores it, not that another mode would", async () => {
    mountSkillsPage(
      shellFollowing(followedSkill({ mode: "frozen" }), MAY_PROPOSE),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const dialog = await openDeploy(user);

    await chooseOlderVersion(user, dialog);

    expect(await restoreReason(dialog)).toBe(
      `Its text comes from ${REPOSITORY}. Restore it there.`,
    );
  });

  it("shows a member the setting and Who gets it off, saying only admins change them, the switch too, and the bin where to delete it, with Restore this version greyed, and asks nothing about pull requests", async () => {
    const shell = shellFollowing(
      followedSkill({ reviewer: false }),
      MAY_PROPOSE,
    );
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await openDeploy(user);

    expect(modeLabelOf(dialog)).toBe("Auto-update");
    expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(true);
    expect(tooltipTextNear(modeSelectOf(dialog))).toBe(MEMBER_TOOLTIP);
    const appliesTo = appliesToOf(dialog);
    expect(appliesTo.textContent).toContain("All of Acme");
    expect(appliesTo.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(appliesTo)).toBe(MEMBER_TOOLTIP);
    await user.click(appliesTo);
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: PICKER_NAME })).toBeNull();
    const onOff = within(dialog).getByRole("switch", { name: "deploy" });
    expect(await tooltipOf(onOff)).toBe(MEMBER_TOOLTIP);
    await user.click(onOff);
    expect(onOff.getAttribute("aria-checked")).toBe("true");
    await expectBinKept(user, dialog);

    await chooseOlderVersion(user, dialog);
    expect(await restoreReason(dialog)).toBe(MEMBER_TOOLTIP);
    expect(shell.callsTo("repository/list")).toEqual([]);
    expect(shell.writes()).toEqual([]);
  });
});

function pullRequest(number: number, by: PullRequest["by"]): PullRequest {
  return {
    number,
    url: `https://github.com/${REPOSITORY}/pull/${number}`,
    by,
    at: minutesAgo(10),
  };
}

const SCRIBES_LINE = "Scribe suggested a change in pull request #12.";
const UNOPENABLE_LINE = "A bot suggested a change in pull request #15.";

function skillWithPullRequests(fields: Partial<ListedSkill>): ListedSkill {
  return followedSkill({
    pullRequests: [
      // Each proposed by a worker, and shown as the worker's bot.
      pullRequest(12, byAgent({})),
      pullRequest(15, byAgent({ botName: null })),
    ],
    ...fields,
  });
}

/** The server moves on to `skill`, and the open page reads the list again. */
async function serverMovesOnTo(
  shell: SkillStoreShell,
  queryClient: QueryClient,
  skill: ListedSkill,
): Promise<void> {
  shell.skills = [skill];
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
    });
  });
}

describe("pull requests open on a followed skill", () => {
  it.each([
    { who: "an admin", reviewer: true, role: "admin" },
    { who: "a member", reviewer: false, role: "editor" },
  ] as const)(
    "tells $who who proposed each, a bot they may not open as A bot, and opens one on GitHub with View",
    async ({ reviewer, role }) => {
      mountSkillsPage(
        shellFollowing(skillWithPullRequests({ reviewer }), MAY_PROPOSE),
        "team",
        role,
      );
      const user = userEvent.setup();
      const dialog = await openDeploy(user);

      const first = within(dialog).getByText(SCRIBES_LINE);
      const second = within(dialog).getByText(UNOPENABLE_LINE);
      expect(
        first.compareDocumentPosition(second) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const views = within(dialog).getAllByRole("button", { name: /^View/ });
      expect(views.map((view) => view.getAttribute("aria-label"))).toEqual([
        "View pull request #12",
        "View pull request #15",
      ]);
      for (const view of views)
        expect(view.querySelector("svg.lucide-external-link")).not.toBeNull();
      expect(
        within(dialog).queryByRole("button", { name: "Review" }),
      ).toBeNull();

      await user.click(views[1]);

      expect(
        linkOpen.openLink.mock.calls.map(([url, kind]) => [url, kind]),
      ).toEqual([[`https://github.com/${REPOSITORY}/pull/15`, "github"]]);
    },
  );

  /** A bot as a server that names several sends each: by its chat. */
  const named = (name: string) => byBotChat(`chat-${name}`, name, null);
  const UNOPENABLE = byBotChat("chat-closed", null, null);
  const ANOTHER_UNOPENABLE = byBotChat("chat-private", null, null);

  it.each<{
    readonly who: string;
    readonly by: PullRequest["by"];
    readonly alsoBy: readonly PullRequest["by"][];
    readonly line: string;
  }>([
    {
      who: "two bots",
      by: named("Scribe"),
      alsoBy: [named("Wren")],
      line: "Scribe and Wren suggested changes in pull request #12.",
    },
    {
      who: "workers of two bots",
      by: byWorkerOf(named("Scribe"), {}),
      alsoBy: [byWorkerOf(named("Wren"), {})],
      line: "Scribe and Wren suggested changes in pull request #12.",
    },
    {
      who: "three bots",
      by: named("Scribe"),
      alsoBy: [named("Wren"), named("Robin")],
      line: "Scribe and 2 more suggested changes in pull request #12.",
    },
    {
      who: "two bots and one they may not open",
      by: named("Scribe"),
      alsoBy: [UNOPENABLE, named("Wren")],
      line: "Scribe and 2 more suggested changes in pull request #12.",
    },
    {
      who: "one they may not open, then a named one",
      by: UNOPENABLE,
      alsoBy: [named("Wren")],
      line: "Wren and a bot suggested changes in pull request #12.",
    },
    {
      who: "a named one and two they may not open",
      by: named("Wren"),
      alsoBy: [UNOPENABLE, ANOTHER_UNOPENABLE],
      line: "Wren and 2 bots suggested changes in pull request #12.",
    },
    {
      who: "two they may not open",
      by: UNOPENABLE,
      alsoBy: [ANOTHER_UNOPENABLE],
      line: "2 bots suggested changes in pull request #12.",
    },
    {
      who: "three they may not open",
      by: UNOPENABLE,
      alsoBy: [ANOTHER_UNOPENABLE, byBotChat("chat-third", null, null)],
      line: "3 bots suggested changes in pull request #12.",
    },
    {
      who: "two agents of one task, with no bot known, named once",
      by: byAgent({
        chatId: "chat-first",
        botChatId: null,
        botName: null,
        taskName: "Release 2.1",
      }),
      alsoBy: [
        byAgent({
          chatId: "chat-second",
          botChatId: null,
          botName: null,
          taskName: "Release 2.1",
        }),
      ],
      line: "Release 2.1 suggested changes in pull request #12.",
    },
    {
      who: "one bot, whose name begins small",
      by: named("release-bot"),
      alsoBy: [],
      line: "release-bot suggested a change in pull request #12.",
    },
  ])(
    "names who proposed changes on one pull request, telling those they may not open once: $who",
    async ({ by, alsoBy, line }) => {
      const skill = followedSkill({
        pullRequests: [{ ...pullRequest(12, by), alsoBy }],
      });
      mountSkillsPage(shellFollowing(skill, MAY_PROPOSE), "team", "admin");

      const dialog = await openDeploy(userEvent.setup());

      expect(within(dialog).getByText(line)).toBeTruthy();
    },
  );

  it("takes a line away once the list no longer carries the pull request, and every line once the skill is no longer followed", async () => {
    const shell = shellFollowing(skillWithPullRequests({}), MAY_PROPOSE);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openDeploy(user);
    expect(within(dialog).getByText(SCRIBES_LINE)).toBeTruthy();

    await serverMovesOnTo(
      shell,
      harness.queryClient,
      followedSkill({ pullRequests: [pullRequest(15, byBot("Scribe"))] }),
    );
    await waitFor(() =>
      expect(within(dialog).queryByText(SCRIBES_LINE)).toBeNull(),
    );
    expect(
      within(dialog).getByText(
        "Scribe suggested a change in pull request #15.",
      ),
    ).toBeTruthy();

    await serverMovesOnTo(
      shell,
      harness.queryClient,
      skillWithPullRequests({ source: null }),
    );
    await waitFor(() =>
      expect(within(dialog).queryByText(/proposed a change/)).toBeNull(),
    );
  });
});

describe("a team's followed skill opened in Personal", () => {
  const TEAM = {
    kind: "team",
    name: "Acme",
    environmentId: ENVIRONMENT_ID,
  } as const;

  it("lets the team's admin choose, asking the team whether Traycer may propose", async () => {
    const shell = shellFollowing(followedSkill({ owner: TEAM }), MAY_PROPOSE);
    mountSkillsPage(shell, "personal", "owner");
    // The skill's own reads go to the team's environment.
    shell.environmentId = null;
    const user = userEvent.setup();

    const dialog = await openDeploy(user);
    await expectOffered(dialog, [AUTO_UPDATE, PROPOSING, FROZEN]);

    const asked = shell
      .callsTo("repository/list")
      .map((call) => JSON.stringify(call.body.caller));
    expect([...new Set(asked)]).toEqual([
      JSON.stringify({ as: "person", environmentId: ENVIRONMENT_ID }),
    ]);
  });

  it("keeps a team's member out of its setting and Who gets it", async () => {
    const shell = shellFollowing(
      followedSkill({ owner: TEAM, reviewer: false }),
      MAY_PROPOSE,
    );
    mountSkillsPage(shell, "personal", "owner");
    shell.environmentId = null;
    const user = userEvent.setup();

    const dialog = await openDeploy(user);

    expect(modeSelectOf(dialog).hasAttribute("disabled")).toBe(true);
    expect(tooltipTextNear(modeSelectOf(dialog))).toBe(MEMBER_TOOLTIP);
    expect(await tooltipOf(appliesToOf(dialog))).toBe(MEMBER_TOOLTIP);
    expect(shell.callsTo("repository/list")).toEqual([]);
  });
});
