import "../../../../../__tests__/test-browser-apis";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  HOTFIX_BOT,
  RELEASE_BOT,
  RELEASE_BOT_PICK,
  RELEASE_TASK_PICK,
  TEAM_OWNER,
  newSkillWaiting,
  skillOn,
} from "./skill-list-world";
import {
  BY_TRAYCER,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  byBot,
  chooseMode,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  labeledModeSelectOf,
  modeTooltipTriggerOf,
  modeValue,
  mountSkillsPage,
  mountSkillsPageForPick,
  mountSkillsPageWithHandlers,
  needsApprovalRowButtons,
  noticeIsShown,
  pickInPicker,
  placesInTwoEnvironments,
  tooltipOf,
  unmountSkillsPage,
  waitForTrigger,
  waitingChange,
  whenQueryState,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

type NewSkillsChoice = "Supervised" | "Self-evolving";

function findNewSkillsTrigger(
  environmentName: string,
  value: NewSkillsChoice,
): Promise<HTMLElement> {
  return screen.findByRole("button", {
    name: `New skills in ${environmentName} ${value}`,
  });
}

async function openNewSkillsDropdown(
  user: UserEvent,
  environmentName: string,
  value: NewSkillsChoice,
): Promise<HTMLElement> {
  await user.click(await findNewSkillsTrigger(environmentName, value));
  return screen.findByRole("menu");
}

function findOption(
  name: NewSkillsChoice,
  ticked: boolean,
): Promise<HTMLElement> {
  return screen.findByRole("menuitemradio", {
    name: new RegExp(`^${name}`),
    checked: ticked,
  });
}

const INITIAL_LIST_FAILURES: readonly {
  readonly reason: string;
  readonly answer: SkillsRequestResult;
}[] = [
  { reason: "fails with no response", answer: { kind: "no_response" } },
  {
    reason: "is refused by the store",
    answer: {
      kind: "answered",
      status: 403,
      text: JSON.stringify({ code: "environment_action_forbidden" }),
    },
  },
];

const PROPOSED_SKILL = [
  "---",
  "name: pr-review",
  "description: Review a pull request before it merges.",
  "---",
  "Read the whole diff first.",
  "Then list what blocks the merge.",
];

/** A team with one skill a bot added: nothing of it is shared or in use yet, so it waits for approval. */
function shellWithNewSkillWaiting(reviewer: boolean): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.reviewer = reviewer;
  shell.skills = [
    listedSkill({
      skillId: "pr-review",
      reviewer,
      mode: "supervised",
      shared: null,
      inUse: null,
      waiting: [
        waitingChange({
          version: "w-new",
          name: "pr-review",
          by: byBot("Scribe"),
          at: minutesAgo(45),
        }),
      ],
    }),
  ];
  shell.addVersion(
    "w-new",
    { "SKILL.md": `${PROPOSED_SKILL.join("\n")}\n` },
    { name: "pr-review" },
  );
  return shell;
}

describe("the New skills control on the Skills page", () => {
  it.each([
    { start: "supervised", current: "Supervised" },
    { start: "self_evolving", current: "Self-evolving" },
  ] as const)(
    "removes the header More menu and shows an admin New skills in Acme ($current) on the picker row with Supervised first and Self-evolving second",
    async ({ start, current }) => {
      const shell = new SkillStoreShell();
      shell.newSkillsMode = start;
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const trigger = await findNewSkillsTrigger("Acme", current);
      expect(screen.getByRole("button", { name: "Add skill" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "More" })).toBeNull();
      expect(screen.getByText("New skills in Acme")).toBeTruthy();
      expect(trigger.textContent).toBe(current);
      const adminTip =
        "Chooses whether new skills created in Acme wait for an admin or apply at once. Existing skills are unchanged.";
      expect(
        await tooltipOf(screen.getByRole("button", { name: adminTip })),
      ).toBe(adminTip);

      await user.click(trigger);
      const menu = await screen.findByRole("menu");
      const options = within(menu).getAllByRole("menuitemradio");
      expect(options).toHaveLength(2);
      const [first, second] = options;
      expect(within(first).getByText("Supervised")).toBeTruthy();
      expect(
        within(first).getByText(
          "A new skill waits for an admin before any agent uses it.",
        ),
      ).toBeTruthy();
      expect(first.getAttribute("aria-checked")).toBe(
        String(start === "supervised"),
      );
      expect(within(second).getByText("Self-evolving")).toBeTruthy();
      expect(
        within(second).getByText("Agents use a new skill at once."),
      ).toBeTruthy();
      expect(second.getAttribute("aria-checked")).toBe(
        String(start === "self_evolving"),
      );
    },
  );

  it.each([
    { kind: "task", pick: RELEASE_TASK_PICK, pickedName: "Release 2.1" },
    { kind: "bot", pick: RELEASE_BOT_PICK, pickedName: "Release bot" },
  ] as const)(
    "names the environment, not the $kind, when opened directly on a $kind pick",
    async ({ pick, pickedName }) => {
      const shell = new SkillStoreShell();
      shell.newSkillsMode = "supervised";
      mountSkillsPageForPick(shell, pick, "admin", {});

      expect(
        await findNewSkillsTrigger("traycerai", "Supervised"),
      ).toBeTruthy();
      expect(screen.getByText("New skills in traycerai")).toBeTruthy();
      expect(screen.queryByText(`New skills in ${pickedName}`)).toBeNull();
    },
  );

  it("keeps naming the environment when switching from the team to a task and a bot in the picker", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    shell.places = placesInTwoEnvironments();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await findNewSkillsTrigger("Acme", "Supervised");

    await pickInPicker(user, "Acme", "Roadmap");
    await waitForTrigger(/^Roadmap/);
    expect(await findNewSkillsTrigger("Acme", "Supervised")).toBeTruthy();
    expect(screen.queryByText(/New skills in Roadmap/)).toBeNull();

    await pickInPicker(user, /^Roadmap/, "Scribe");
    await waitForTrigger(/^Scribe/);
    expect(await findNewSkillsTrigger("Acme", "Supervised")).toBeTruthy();
    expect(screen.queryByText(/New skills in Scribe/)).toBeNull();
  });

  it("tells a person in Personal that new skills wait for them in both the tooltip and the Supervised description", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();

    const trigger = await findNewSkillsTrigger("Personal", "Supervised");
    expect(screen.getByText("New skills in Personal")).toBeTruthy();
    const personalTip =
      "Chooses whether new skills created in Personal wait for you or apply at once. Existing skills are unchanged.";
    expect(
      await tooltipOf(screen.getByRole("button", { name: personalTip })),
    ).toBe(personalTip);

    await user.click(trigger);
    const menu = await screen.findByRole("menu");
    const supervised = await findOption("Supervised", true);
    expect(
      within(supervised).getByText(
        "A new skill waits for you before any agent uses it.",
      ),
    ).toBeTruthy();
    expect(
      within(menu).queryByText(
        "A new skill waits for an admin before any agent uses it.",
      ),
    ).toBeNull();
  });

  it.each([
    { start: "supervised", value: "Supervised" },
    { start: "self_evolving", value: "Self-evolving" },
  ] as const)(
    "shows a member plain read-only text for $value with an info tooltip and no dropdown",
    async ({ start, value }) => {
      const shell = new SkillStoreShell();
      shell.reviewer = false;
      shell.newSkillsMode = start;
      mountSkillsPage(shell, "team", "editor");

      expect(
        await screen.findByText(`New skills in Acme start ${value}`),
      ).toBeTruthy();
      const memberTip = `New skills created in Acme start ${value}. Only admins change this.`;
      expect(
        await tooltipOf(screen.getByRole("button", { name: memberTip })),
      ).toBe(memberTip);
      expect(
        screen.queryByRole("button", { name: /^New skills in Acme/ }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: value })).toBeNull();
    },
  );

  it.each([
    {
      initially: "self_evolving",
      from: "Self-evolving",
      to: "Supervised",
      sends: "supervised",
      notice: "New skills start Supervised",
    },
    {
      initially: "supervised",
      from: "Supervised",
      to: "Self-evolving",
      sends: "self_evolving",
      notice: "New skills start Self-evolving",
    },
  ] as const)(
    "saves when an admin chooses $to, updates the trigger, shows '$notice', and ticks $to on reopen",
    async ({ initially, from, to, sends, notice }) => {
      const shell = new SkillStoreShell();
      shell.newSkillsMode = initially;
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await openNewSkillsDropdown(user, "Acme", from);

      await user.click(await findOption(to, false));

      await findNotice(notice);
      expect(shell.callsTo("new-skills")).toMatchObject([
        {
          body: {
            caller: { as: "person", environmentId: ENVIRONMENT_ID },
            mode: sends,
          },
        },
      ]);
      const updated = await findNewSkillsTrigger("Acme", to);
      expect(updated.textContent).toBe(to);
      await waitFor(() => {
        expect(updated.hasAttribute("disabled")).toBe(false);
      });

      await user.click(updated);
      expect(await findOption(to, true)).toBeTruthy();
      expect(await findOption(from, false)).toBeTruthy();
    },
  );

  it("opens by keyboard on Supervised, so Enter without moving keeps a Supervised team Supervised", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    (await findNewSkillsTrigger("Acme", "Supervised")).focus();
    await user.keyboard("{Enter}");
    const supervised = await findOption("Supervised", true);
    await waitFor(() => {
      expect(document.activeElement).toBe(supervised);
    });
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(shell.callsTo("new-skills")).toEqual([]);

    await openNewSkillsDropdown(user, "Acme", "Supervised");
    await user.click(await findOption("Self-evolving", false));
    await findNotice("New skills start Self-evolving");
    expect(shell.callsTo("new-skills")).toMatchObject([
      { body: { mode: "self_evolving" } },
    ]);
  });

  it("sends no request when an admin picks the already-selected option", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openNewSkillsDropdown(user, "Acme", "Supervised");

    await user.click(await findOption("Supervised", true));

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(shell.callsTo("new-skills")).toEqual([]);
    expect(noticeIsShown("New skills start Supervised")).toBe(false);
    expect(noticeIsShown("New skills start Self-evolving")).toBe(false);
  });

  it("disables the trigger and Needs approval Change while a save is in flight and updates cleanly once the store answers", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.newSkillsMode = "supervised";
    const answer = shell.hold("new-skills");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const change = within(strip).getByRole("button", { name: "Change" });
    expect(change.hasAttribute("disabled")).toBe(false);
    await openNewSkillsDropdown(user, "Acme", "Supervised");

    await user.click(await findOption("Self-evolving", false));

    const pendingTrigger = await findNewSkillsTrigger("Acme", "Supervised");
    await waitFor(() => {
      expect(pendingTrigger.hasAttribute("disabled")).toBe(true);
      expect(change.hasAttribute("disabled")).toBe(true);
    });
    await user.click(pendingTrigger);
    await user.click(change);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(shell.callsTo("new-skills")).toHaveLength(1);

    answer();

    await findNotice("New skills start Self-evolving");
    const settledTrigger = await findNewSkillsTrigger("Acme", "Self-evolving");
    await waitFor(() => {
      expect(settledTrigger.hasAttribute("disabled")).toBe(false);
    });
    expect(
      within(
        screen.getByRole("region", { name: "Needs approval" }),
      ).queryByRole("button", { name: "Change" }),
    ).toBeNull();
    expect(shell.callsTo("new-skills")).toHaveLength(1);
    await user.click(settledTrigger);
    expect(await findOption("Self-evolving", true)).toBeTruthy();
  });

  it("renders no control while the list is loading, then shows the store's value once it answers", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    const answerList = shell.hold("list");
    mountSkillsPage(shell, "team", "admin");

    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Add skill" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(shell.callsTo("list")).toHaveLength(1);
    });
    expect(screen.queryByText(/New skills in/)).toBeNull();
    expect(screen.queryByRole("button", { name: /New skills in/ })).toBeNull();

    answerList();

    expect(await findNewSkillsTrigger("Acme", "Supervised")).toBeTruthy();
  });

  it.each(INITIAL_LIST_FAILURES)(
    "renders no control when the initial list read $reason",
    async ({ answer }) => {
      const shell = new SkillStoreShell();
      shell.newSkillsMode = "supervised";
      shell.failing.set("list", answer);
      mountSkillsPage(shell, "team", "admin");

      expect(
        await screen.findByText("Couldn't read Acme's skills."),
      ).toBeTruthy();
      await waitFor(() => {
        expect(
          screen
            .getByRole("button", { name: "Add skill" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
      expect(screen.queryByText(/New skills in/)).toBeNull();
      expect(
        screen.queryByRole("button", { name: /New skills in/ }),
      ).toBeNull();
    },
  );

  it("sends no list read and renders no control when environment.list does not carry the picked environment", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPageWithHandlers(shell, "team", "admin", {
      "environment.list": () => ({ environments: [] }),
    });

    expect(
      await screen.findByText("These settings are no longer available."),
    ).toBeTruthy();
    // A stored pick cannot mount the page inside an unavailable team.
    expect(screen.queryByRole("button", { name: "Add skill" })).toBeNull();
    expect(shell.callsTo("list")).toEqual([]);
    expect(screen.queryByText(/New skills in/)).toBeNull();
    expect(screen.queryByRole("button", { name: /New skills in/ })).toBeNull();
  });

  it("closes an open dropdown, disables the trigger and Change on a failed re-read, and does not pop the menu back open after Retry", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.newSkillsMode = "supervised";
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const trigger = await findNewSkillsTrigger("Acme", "Supervised");
    const change = within(strip).getByRole("button", { name: "Change" });
    expect(trigger.hasAttribute("disabled")).toBe(false);
    expect(change.hasAttribute("disabled")).toBe(false);

    await user.click(trigger);
    expect(await screen.findByRole("menu")).toBeTruthy();

    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    shell.failing.set("list", { kind: "no_response" });
    const failed = whenQueryState(harness, listKey, () => {
      const state = harness.queryClient.getQueryState(listKey);
      return state?.status === "error" && state.fetchStatus === "idle";
    });

    fireEvent(window, new Event("focus"));
    await act(async () => {
      await failed;
    });

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
      expect(trigger.hasAttribute("disabled")).toBe(true);
      expect(change.hasAttribute("disabled")).toBe(true);
    });
    await user.click(trigger);
    await user.click(change);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(shell.callsTo("new-skills")).toEqual([]);

    shell.failing.delete("list");
    const recovered = whenQueryState(harness, listKey, () => {
      const state = harness.queryClient.getQueryState(listKey);
      return state?.status === "success" && state.fetchStatus === "idle";
    });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {
      await recovered;
    });

    await waitFor(() => {
      expect(trigger.hasAttribute("disabled")).toBe(false);
      expect(change.hasAttribute("disabled")).toBe(false);
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("the Needs approval explanation for new skills", () => {
  it("shows an admin why new skills wait, focuses and opens the picker-row dropdown on Change, hides the line on Self-evolving, and brings it back on Supervised", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const trigger = await findNewSkillsTrigger("Acme", "Supervised");
    expect(
      within(strip).getByText(
        "New skills in Acme start Supervised, so new ones wait here.",
      ),
    ).toBeTruthy();
    let triggerFocused = false;
    trigger.addEventListener("focus", () => {
      triggerFocused = true;
    });

    await user.click(within(strip).getByRole("button", { name: "Change" }));

    const menu = await screen.findByRole("menu");
    expect(triggerFocused).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(menu.contains(document.activeElement)).toBe(true);

    await user.click(await findOption("Self-evolving", false));

    await findNotice("New skills start Self-evolving");
    const selfEvolvingTrigger = await findNewSkillsTrigger(
      "Acme",
      "Self-evolving",
    );
    const stripAfterUnfreeze = screen.getByRole("region", {
      name: "Needs approval",
    });
    expect(
      within(stripAfterUnfreeze).queryByText(
        "New skills in Acme start Supervised, so new ones wait here.",
      ),
    ).toBeNull();
    expect(
      within(stripAfterUnfreeze).queryByRole("button", { name: "Change" }),
    ).toBeNull();
    await waitFor(() => {
      expect(selfEvolvingTrigger.hasAttribute("disabled")).toBe(false);
    });

    await user.click(selfEvolvingTrigger);
    await user.click(await findOption("Supervised", false));

    await findNotice("New skills start Supervised");
    await findNewSkillsTrigger("Acme", "Supervised");
    const stripAfterFreeze = screen.getByRole("region", {
      name: "Needs approval",
    });
    expect(
      await within(stripAfterFreeze).findByText(
        "New skills in Acme start Supervised, so new ones wait here.",
      ),
    ).toBeTruthy();
    expect(
      within(stripAfterFreeze).getByRole("button", { name: "Change" }),
    ).toBeTruthy();
  });

  it("opens the picker-row dropdown when Change is activated by keyboard and returns focus to the trigger on Escape", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const trigger = await findNewSkillsTrigger("Acme", "Supervised");
    const change = within(strip).getByRole("button", { name: "Change" });

    change.focus();
    expect(document.activeElement).toBe(change);
    await user.keyboard("{Enter}");

    const menu = await screen.findByRole("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(menu.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows a member why new skills wait without a Change button", async () => {
    const shell = shellWithNewSkillWaiting(false);
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "editor");

    const strip = await screen.findByRole("region", { name: "Needs approval" });

    expect(
      within(strip).getByText(
        "New skills in Acme start Supervised, so new ones wait here.",
      ),
    ).toBeTruthy();
    expect(within(strip).queryByRole("button", { name: "Change" })).toBeNull();
  });

  it("hides the new-skills explanation when new skills start Supervised and Needs approval holds only edits, removals, restores, or updates", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    shell.skills = [
      listedSkill({
        skillId: "edited",
        waiting: [
          waitingChange({
            version: "w-edit",
            name: "edited",
            at: minutesAgo(40),
          }),
        ],
      }),
      listedSkill({
        skillId: "removing",
        waiting: [
          waitingChange({
            version: "w-remove",
            name: "removing",
            gone: true,
            at: minutesAgo(30),
          }),
        ],
      }),
      listedSkill({
        skillId: "restoring",
        shared: "restoring-v1",
        inUse: null,
        waiting: [
          waitingChange({
            version: "w-restore",
            name: "restoring",
            places: [WHOLE_ENVIRONMENT],
            at: minutesAgo(20),
          }),
        ],
      }),
      listedSkill({
        skillId: "copy-traycer-update",
        builtIn: { name: "traycer-update", settled: "s1" },
        inUse: null,
        waiting: [
          waitingChange({
            version: "w-update",
            name: "traycer-update",
            by: BY_TRAYCER,
            places: [WHOLE_ENVIRONMENT],
            at: minutesAgo(10),
          }),
        ],
      }),
    ];
    mountSkillsPage(shell, "team", "admin");

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(await findNewSkillsTrigger("Acme", "Supervised")).toBeTruthy();
    expect(needsApprovalRowButtons(strip, false)).toHaveLength(4);
    expect(
      within(strip).queryByText(/start Supervised, so new ones wait here/),
    ).toBeNull();
    expect(within(strip).queryByRole("button", { name: "Change" })).toBeNull();
  });

  it("hides the new-skills explanation on a bot pick when the only waiting new skill belongs to another bot", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = "supervised";
    shell.skills = [
      {
        ...skillOn(TEAM_OWNER, "review-steps", [RELEASE_BOT]),
        waiting: [
          waitingChange({
            version: "w-edit",
            name: "review-steps",
            places: [RELEASE_BOT],
            at: minutesAgo(20),
          }),
        ],
      },
      newSkillWaiting("hotfix-only", [HOTFIX_BOT], 10),
    ];
    mountSkillsPageForPick(shell, RELEASE_BOT_PICK, "admin", {});

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(await findNewSkillsTrigger("traycerai", "Supervised")).toBeTruthy();
    expect(needsApprovalRowButtons(strip, false)).toHaveLength(1);
    expect(
      within(strip).queryByText(/start Supervised, so new ones wait here/),
    ).toBeNull();
    expect(within(strip).queryByRole("button", { name: "Change" })).toBeNull();
  });
});

async function openReview(user: UserEvent): Promise<HTMLElement> {
  const strip = await screen.findByRole("region", { name: "Needs approval" });
  await user.click(needsApprovalRowButtons(strip, false)[0]);
  return screen.findByRole("dialog");
}

async function accept(user: UserEvent, review: HTMLElement): Promise<void> {
  const button = within(review).getByRole("button", { name: "Accept" });
  // Nobody settles a proposal they have not been shown.
  await waitFor(() => {
    expect(button.hasAttribute("disabled")).toBe(false);
  });
  await user.click(button);
}

describe("the review of a new skill waiting for approval", () => {
  it("reads the skill, with Once accepted set to how new skills start here, instead of comparing it with an empty Now", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(
      within(review).getByRole("heading", { name: "pr-review" }),
    ).toBeTruthy();
    expect(within(review).getByText("New skill from Scribe")).toBeTruthy();
    expect(within(review).getByText(/·\s*45m/)).toBeTruthy();
    expect(within(review).queryByText(/^Change from/)).toBeNull();
    expect(within(review).queryByText("Now")).toBeNull();
    expect(within(review).queryByText("Proposed")).toBeNull();
    expect(within(review).queryByTestId("diff-patch")).toBeNull();
    expect(
      await within(review).findByText(/Read the whole diff first/),
    ).toBeTruthy();
    const text = review.textContent;
    const descriptionAt = text.indexOf(
      "Review a pull request before it merges.",
    );
    const whyAt = text.indexOf("Why: Tightened the steps.");
    const appliesAt = text.indexOf("Applies to");
    const onceAt = text.indexOf("Once accepted");
    const matterAt = text.indexOf("name: pr-review");
    const bodyAt = text.indexOf("Read the whole diff first.");
    expect(descriptionAt).toBeGreaterThanOrEqual(0);
    expect(whyAt).toBeGreaterThan(descriptionAt);
    expect(appliesAt).toBeGreaterThan(whyAt);
    expect(onceAt).toBeGreaterThan(appliesAt);
    expect(matterAt).toBeGreaterThan(onceAt);
    expect(bodyAt).toBeGreaterThan(matterAt);
    expect(within(review).getByText("All of Acme")).toBeTruthy();
    const matter = within(review).getByText(/name: pr-review/);
    expect(matter.tagName).toBe("PRE");
    expect(matter.textContent).toBe(
      "---\nname: pr-review\ndescription: Review a pull request before it merges.\n---",
    );
    const choice = labeledModeSelectOf(review, "Once accepted");
    expect(modeValue(choice)).toBe("Supervised");
    expect(choice.hasAttribute("disabled")).toBe(false);
    expect(
      within(review).getByRole("button", { name: "Decline" }),
    ).toBeTruthy();
    expect(within(review).getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(within(review).queryByText("Waiting for an admin")).toBeNull();
  });

  it.each([
    {
      held: "a waiting new skill where new skills start Self-evolving",
      skillMode: "supervised",
      preset: "Self-evolving",
    },
    {
      held: "a skill brought over at a commit or tag, which starts Frozen",
      skillMode: "frozen",
      preset: "Frozen",
    },
  ] as const)(
    "offers all three modes once accepted, starting on $preset for $held",
    async ({ skillMode, preset }) => {
      const shell = shellWithNewSkillWaiting(true);
      shell.skills = shell.skills.map((skill) => ({
        ...skill,
        mode: skillMode,
      }));
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);

      const choice = await within(review).findByRole("combobox", {
        name: "Once accepted",
      });
      expect(modeValue(choice)).toBe(preset);
      await user.click(choice);
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual([
        expect.stringMatching(/^Self-evolving/),
        expect.stringMatching(/^Supervised/),
        expect.stringMatching(/^Frozen/),
      ]);
    },
  );

  it("says agents can use the skill now when an admin accepts it Frozen, and the page then lists it with the lock", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.onWrite = () => {
      shell.skills = [
        listedSkill({
          skillId: "pr-review",
          mode: "frozen",
          shared: "w-new",
          inUse: {
            version: "w-new",
            name: "pr-review",
            description: null,
            places: [WHOLE_ENVIRONMENT],
            changedAt: Date.now(),
          },
        }),
      ];
      return answered({
        outcome: "live",
        skillId: "pr-review",
        version: "w-new",
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    await within(review).findByRole("combobox", { name: "Once accepted" });
    await chooseMode(user, review, "Once accepted", "Frozen");
    await accept(user, review);

    await findNotice("Accepted. Agents can use pr-review now.");
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "pr-review",
        base: null,
        replaced: ["w-new"],
        result: { version: "w-new" },
        reason: "Accepted",
        mode: "frozen",
      },
    ]);
    const row = await findListRow("pr-review");
    expect(within(row).getByLabelText("Frozen")).toBeTruthy();
  });

  it("sends Self-evolving when the reviewer chooses it before Accept", async () => {
    const shell = shellWithNewSkillWaiting(true);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    await within(review).findByRole("combobox", { name: "Once accepted" });
    await chooseMode(user, review, "Once accepted", "Self-evolving");

    expect(modeValue(labeledModeSelectOf(review, "Once accepted"))).toBe(
      "Self-evolving",
    );
    await accept(user, review);
    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "reconcile",
          skillId: "pr-review",
          base: null,
          replaced: ["w-new"],
          result: { version: "w-new" },
          reason: "Accepted",
          mode: "self_evolving",
        },
      ]);
    });
  });

  it("keeps the review busy with no partial summary or file pane, and Accept and Decline off, until the skill's SKILL.md has been read", async () => {
    const shell = shellWithNewSkillWaiting(true);
    const release = shell.hold("files");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    await waitFor(() => {
      expect(shell.callsTo("files")).toHaveLength(1);
    });

    const status = within(review).getByRole("status");
    expect(status.textContent).toBe("Loading skill change");
    const body = review.querySelector('[aria-busy="true"]');
    expect(body).toBeInstanceOf(HTMLElement);
    if (!(body instanceof HTMLElement)) {
      throw new Error("expected a busy review body");
    }
    expect(
      within(review).queryByText("Review a pull request before it merges."),
    ).toBeNull();
    expect(within(review).queryByText("Why: Tightened the steps.")).toBeNull();
    expect(within(review).queryByText("Applies to")).toBeNull();
    expect(within(review).queryByText("All of Acme")).toBeNull();
    expect(
      within(review).queryByRole("combobox", { name: "Once accepted" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "SKILL.md" }),
    ).toBeNull();
    expect(within(review).queryByText(/Read the whole diff first/)).toBeNull();
    const footer = review.querySelector('[data-slot="dialog-footer"]');
    expect(footer).toBeInstanceOf(HTMLElement);
    if (!(footer instanceof HTMLElement)) {
      throw new Error("expected the review footer to remain mounted");
    }
    const decision = (name: "Accept" | "Decline") =>
      within(footer).getByRole("button", { name });
    expect(decision("Accept").hasAttribute("disabled")).toBe(true);
    expect(decision("Decline").hasAttribute("disabled")).toBe(true);

    release();

    expect(
      await within(review).findByText(/Read the whole diff first/),
    ).toBeTruthy();
    expect(body.getAttribute("aria-busy")).toBe("false");
    expect(within(review).getByRole("status")).toBe(status);
    expect(status.textContent).toBe("");
    expect(
      within(review).getByText("Review a pull request before it merges."),
    ).toBeTruthy();
    expect(within(review).getByText("Why: Tightened the steps.")).toBeTruthy();
    expect(within(review).getByText("Applies to")).toBeTruthy();
    expect(within(review).getByText("All of Acme")).toBeTruthy();
    expect(
      within(review).getByRole("combobox", { name: "Once accepted" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "SKILL.md" }),
    ).toBeTruthy();
    expect(footer.isConnected).toBe(true);
    await waitFor(() => {
      expect(decision("Accept").hasAttribute("disabled")).toBe(false);
    });
    expect(decision("Decline").hasAttribute("disabled")).toBe(false);
  });

  it("keeps Accept and Decline off when a re-read of the new skill fails", async () => {
    const shell = shellWithNewSkillWaiting(true);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    // The harness drops a read the moment nothing shows it. The page keeps a
    // version it has already read, and a failed re-read of that version is
    // what used to leave Accept and Decline on.
    const versionKey = skillStoreQueryKeys.version(
      SIGNED_IN_USER,
      ENVIRONMENT_ID,
      "pr-review",
      "w-new",
    );
    harness.queryClient.setQueryDefaults(versionKey, {
      gcTime: Number.POSITIVE_INFINITY,
    });
    const user = userEvent.setup();
    const review = await openReview(user);
    expect(
      await within(review).findByText(/Read the whole diff first/),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        within(review)
          .getByRole("button", { name: "Accept" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    await user.click(within(review).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(harness.queryClient.getQueryData(versionKey)).toBeDefined();
    shell.failing.set("version", { kind: "no_response" });

    const again = await openReview(user);

    expect(
      await within(again).findByText("Couldn't read this skill."),
    ).toBeTruthy();
    expect(within(again).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      within(again)
        .getByRole("button", { name: "Accept" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(again)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(within(again).queryByText(/Read the whole diff first/)).toBeNull();
  });

  it("shows a member the switch locked, and Waiting for an admin with Close", async () => {
    const shell = shellWithNewSkillWaiting(false);
    shell.newSkillsMode = "supervised";
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();

    const review = await openReview(user);

    const choice = await within(review).findByRole("combobox", {
      name: "Once accepted",
    });
    expect(choice.hasAttribute("disabled")).toBe(true);
    expect(modeValue(choice)).toBe("Supervised");
    const tooltipTrigger = modeTooltipTriggerOf(choice);
    if (tooltipTrigger === null) {
      throw new Error("Expected member-only tooltip trigger on Once accepted.");
    }
    expect(await tooltipOf(tooltipTrigger)).toBe("Only admins change this.");
    const waiting = within(review).getByText("Waiting for an admin");
    const footer = waiting.parentElement;
    if (footer === null) throw new Error("The waiting line has no footer.");
    expect(within(footer).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(within(review).queryByRole("button", { name: "Accept" })).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Decline" }),
    ).toBeNull();
  });

  it("keeps 'Change from' and the plain notice for a change to a skill in use here that is not shared yet", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        shared: null,
        waiting: [
          waitingChange({
            version: "w1",
            name: "notes",
            by: byBot("Scribe"),
            at: minutesAgo(45),
          }),
        ],
      }),
    ];
    shell.addVersion("w1", { "SKILL.md": "new line\n" }, { name: "notes" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(within(review).getByText("Change from Scribe")).toBeTruthy();
    expect(within(review).getByText(/·\s*45m/)).toBeTruthy();
    expect(within(review).queryByText(/^New skill from/)).toBeNull();
    await accept(user, review);
    await findNotice("Accepted");
  });
});
