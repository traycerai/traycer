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
import { RELEASE_BOT_PICK, RELEASE_TASK_PICK } from "./skill-list-world";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  byBot,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageForPick,
  mountSkillsPageWithHandlers,
  noticeIsShown,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  whenQueryState,
  openPageTab,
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

async function findNewSkillsTrigger(
  environmentName: string,
  value: NewSkillsChoice,
): Promise<HTMLElement> {
  await openPageTab("Settings");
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

describe("the New skills control on the Settings tab", () => {
  it.each([
    { start: "supervised", current: "Supervised" },
    { start: "self_evolving", current: "Self-evolving" },
  ] as const)(
    "removes the header More menu and shows an admin New skills in Acme ($current) with Supervised first and Self-evolving second",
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
      await openPageTab("Settings");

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

  it("disables the trigger while a save is in flight and updates cleanly once the store answers", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.newSkillsMode = "supervised";
    const answer = shell.hold("new-skills");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openNewSkillsDropdown(user, "Acme", "Supervised");

    await user.click(await findOption("Self-evolving", false));

    const pendingTrigger = await findNewSkillsTrigger("Acme", "Supervised");
    await waitFor(() => {
      expect(pendingTrigger.hasAttribute("disabled")).toBe(true);
    });
    await user.click(pendingTrigger);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(shell.callsTo("new-skills")).toHaveLength(1);

    answer();

    await findNotice("New skills start Self-evolving");
    const settledTrigger = await findNewSkillsTrigger("Acme", "Self-evolving");
    await waitFor(() => {
      expect(settledTrigger.hasAttribute("disabled")).toBe(false);
    });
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
    await openPageTab("Settings");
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
      await openPageTab("Settings");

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
    expect(
      screen
        .getByRole("button", { name: "Add skill" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(shell.callsTo("list")).toEqual([]);
    expect(screen.queryByText(/New skills in/)).toBeNull();
    expect(screen.queryByRole("button", { name: /New skills in/ })).toBeNull();
  });

  it("closes an open dropdown, disables the trigger on a failed re-read, and does not pop the menu back open after Retry", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.newSkillsMode = "supervised";
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const trigger = await findNewSkillsTrigger("Acme", "Supervised");
    expect(trigger.hasAttribute("disabled")).toBe(false);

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
    });
    await user.click(trigger);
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
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
