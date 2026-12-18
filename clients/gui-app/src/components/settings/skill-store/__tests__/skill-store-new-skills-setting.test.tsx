import "../../../../../__tests__/test-browser-apis";
import type { ReactNode } from "react";
import { Toaster } from "sonner";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { teamEnvironments } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  mountTeamPage,
  personalPoolSource,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SkillsForPick } from "@/components/settings/skill-store/skills-for-pick";
import { SkillsPageMenu } from "@/components/settings/skill-store/skills-page-menu";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  environmentPick,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  byBot,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  signInAsPerson,
  unmountSkillsPage,
  waitingChange,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const ACME: SkillsPickEnvironment = {
  environmentId: ENVIRONMENT_ID,
  name: "Acme",
  personal: false,
};

/** The environment the support's Personal source names. */
const PERSONAL: SkillsPickEnvironment = {
  environmentId: "env-personal",
  name: "Personal",
  personal: true,
};

/**
 * What the Skills page puts on an environment: its ⋯ menu and the list under
 * it, wired as the page wires them. `mountSkillsPage` still gives the page an
 * `environmentId`, but the page now opens on the pick it remembers, so this
 * puts the same two on the environment directly.
 */
function SkillsPageContent(props: {
  readonly environment: SkillsPickEnvironment;
}): ReactNode {
  return (
    <>
      <SkillsPageMenu environment={props.environment} />
      <SkillsForPick
        pick={environmentPick(props.environment)}
        onPick={() => undefined}
      />
    </>
  );
}

/** Mounts the page's menu and list for `environment`, as `role` sees it, with the notices shown. */
function mountPage(
  shell: SkillStoreShell,
  environment: SkillsPickEnvironment,
  role: "owner" | "admin" | "editor",
): TeamPageHarness {
  const harness = mountTeamPage(
    environment.personal ? personalPoolSource() : poolSource(role),
    { "environment.list": () => teamEnvironments },
  );
  shell.environmentId = environment.environmentId;
  signInAsPerson(harness, shell);
  render(
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <SkillsPageContent environment={environment} />
        <Toaster />
      </RunnerHostProvider>
    </harness.Wrapper>,
  );
  return harness;
}

async function openMenu(user: UserEvent): Promise<void> {
  await user.click(await screen.findByRole("button", { name: "More" }));
}

/** The menu's option by its word, once the list that says which one is set has been read. */
function findOption(
  name: "Self-evolving" | "Frozen",
  ticked: boolean,
): Promise<HTMLElement> {
  return screen.findByRole("menuitemradio", {
    name: new RegExp(`^${name}`),
    checked: ticked,
  });
}

describe("the setting for how new skills start, in the Skills page's menu", () => {
  it("offers an admin both ways a new skill can start, with Self-evolving ticked by default", async () => {
    mountPage(new SkillStoreShell(), ACME, "admin");
    const user = userEvent.setup();

    await openMenu(user);

    const selfEvolving = await findOption("Self-evolving", true);
    const frozen = await findOption("Frozen", false);
    expect(screen.getByText("New skills in Acme")).toBeTruthy();
    expect(
      within(selfEvolving).getByText("Agents use a new skill at once."),
    ).toBeTruthy();
    expect(
      within(frozen).getByText(
        "A new skill waits for an admin before any agent uses it.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Only admins change this." }),
    ).toBeNull();
  });

  it("shows a member what is set and what each option means, and lets them choose neither", async () => {
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.newSkillsFrozen = true;
    mountPage(shell, ACME, "editor");
    const user = userEvent.setup();

    await openMenu(user);

    const frozen = await findOption("Frozen", true);
    const selfEvolving = await findOption("Self-evolving", false);
    expect(
      screen.getByRole("button", { name: "Only admins change this." }),
    ).toBeTruthy();
    expect(
      within(frozen).getByText(
        "A new skill waits for an admin before any agent uses it.",
      ),
    ).toBeTruthy();
    expect(frozen.getAttribute("aria-disabled")).toBe("true");
    expect(selfEvolving.getAttribute("aria-disabled")).toBe("true");

    await user.click(selfEvolving);

    expect(shell.callsTo("new-skills")).toEqual([]);
  });

  it.each([
    {
      held: false,
      choice: "Frozen",
      sends: true,
      notice: "New skills start Frozen",
    },
    {
      held: true,
      choice: "Self-evolving",
      sends: false,
      notice: "New skills start Self-evolving",
    },
  ] as const)(
    "tells the store when an admin chooses $choice, says '$notice', and finds it ticked when the menu is opened again",
    async ({ held, choice, sends, notice }) => {
      const shell = new SkillStoreShell();
      shell.newSkillsFrozen = held;
      mountPage(shell, ACME, "admin");
      const user = userEvent.setup();
      await openMenu(user);

      await user.click(await findOption(choice, false));

      await findNotice(notice);
      expect(shell.callsTo("new-skills")).toMatchObject([
        {
          body: {
            caller: { as: "person", environmentId: ENVIRONMENT_ID },
            frozen: sends,
          },
        },
      ]);
      await openMenu(user);
      expect(await findOption(choice, true)).toBeTruthy();
    },
  );

  it("holds both choices while a change is on its way, even when the menu is closed and opened again, and frees them once the store has answered", async () => {
    const shell = new SkillStoreShell();
    const answer = shell.hold("new-skills");
    mountPage(shell, ACME, "admin");
    const user = userEvent.setup();
    await openMenu(user);
    await user.click(await findOption("Frozen", false));

    await openMenu(user);

    const frozen = await findOption("Frozen", false);
    const selfEvolving = await findOption("Self-evolving", true);
    expect(frozen.getAttribute("aria-disabled")).toBe("true");
    expect(selfEvolving.getAttribute("aria-disabled")).toBe("true");
    await user.click(frozen);
    expect(shell.callsTo("new-skills")).toHaveLength(1);

    answer();

    await findNotice("New skills start Frozen");
    const nowFrozen = await findOption("Frozen", true);
    await waitFor(() => {
      expect(nowFrozen.hasAttribute("aria-disabled")).toBe(false);
    });
  });

  it("tells a person in Personal that a new skill waits for them, not for an admin", async () => {
    mountPage(new SkillStoreShell(), PERSONAL, "owner");
    const user = userEvent.setup();

    await openMenu(user);

    const frozen = await findOption("Frozen", false);
    expect(screen.getByText("New skills in Personal")).toBeTruthy();
    expect(
      within(frozen).getByText(
        "A new skill waits for you before any agent uses it.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(
        "A new skill waits for an admin before any agent uses it.",
      ),
    ).toBeNull();
  });
});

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
      frozen: true,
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

async function openReview(
  user: UserEvent,
  name: "Review" | "View",
): Promise<HTMLElement> {
  const strip = await screen.findByRole("region", { name: "Needs approval" });
  await user.click(within(strip).getByRole("button", { name }));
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
  it("reads the skill, with Once accepted set to Frozen, instead of comparing it with an empty Now", async () => {
    mountPage(shellWithNewSkillWaiting(true), ACME, "admin");
    const user = userEvent.setup();

    const review = await openReview(user, "Review");

    expect(
      within(review).getByRole("heading", { name: "pr-review" }),
    ).toBeTruthy();
    expect(
      within(review).getByText("New skill from Scribe · 45m"),
    ).toBeTruthy();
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
    const choice = within(review).getByRole("group", { name: "Once accepted" });
    expect(
      within(choice).getByRole("button", { name: "Frozen", pressed: true }),
    ).toBeTruthy();
    expect(
      within(choice).getByRole("button", {
        name: "Self-evolving",
        pressed: false,
      }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", {
        name: "Self-evolving: agents' changes apply at once. Frozen: they wait for approval.",
      }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Decline" }),
    ).toBeTruthy();
    expect(within(review).getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(within(review).queryByText("Waiting for an admin")).toBeNull();
  });

  it("says agents can use the skill now when an admin accepts it, and the page then lists it with the lock", async () => {
    const shell = shellWithNewSkillWaiting(true);
    shell.onWrite = () => {
      shell.skills = [
        listedSkill({
          skillId: "pr-review",
          frozen: true,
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
    mountPage(shell, ACME, "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "Review");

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
        frozen: true,
      },
    ]);
    const row = await findListRow("pr-review");
    expect(within(row).getByLabelText("Frozen")).toBeTruthy();
  });

  it("sends the skill unfrozen when the reviewer chooses Self-evolving before Accept", async () => {
    const shell = shellWithNewSkillWaiting(true);
    mountPage(shell, ACME, "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "Review");
    const choice = await within(review).findByRole("group", {
      name: "Once accepted",
    });

    await user.click(
      within(choice).getByRole("button", { name: "Self-evolving" }),
    );

    expect(
      within(choice)
        .getByRole("button", { name: "Self-evolving" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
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
          frozen: false,
        },
      ]);
    });
  });

  it("keeps the review busy with no partial summary or file pane, and Accept and Decline off, until the skill's SKILL.md has been read", async () => {
    const shell = shellWithNewSkillWaiting(true);
    const release = shell.hold("files");
    mountPage(shell, ACME, "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "Review");
    await waitFor(() => {
      expect(shell.callsTo("files")).toHaveLength(1);
    });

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
      within(review).queryByRole("group", { name: "Once accepted" }),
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
    expect(
      within(review).getByText("Review a pull request before it merges."),
    ).toBeTruthy();
    expect(within(review).getByText("Why: Tightened the steps.")).toBeTruthy();
    expect(within(review).getByText("Applies to")).toBeTruthy();
    expect(within(review).getByText("All of Acme")).toBeTruthy();
    expect(
      within(review).getByRole("group", { name: "Once accepted" }),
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
    const harness = mountPage(shell, ACME, "admin");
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
    const review = await openReview(user, "Review");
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

    const again = await openReview(user, "Review");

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
    mountPage(shellWithNewSkillWaiting(false), ACME, "editor");
    const user = userEvent.setup();

    const review = await openReview(user, "View");

    const choice = await within(review).findByRole("group", {
      name: "Once accepted",
    });
    expect(choice.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(choice)
        .getByRole("button", { name: "Frozen" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(choice)
        .getByRole("button", { name: "Self-evolving" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(choice)
        .getByRole("button", { name: "Frozen" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      within(review).getByRole("button", { name: "Only admins change this." }),
    ).toBeTruthy();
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
    mountPage(shell, ACME, "admin");
    const user = userEvent.setup();

    const review = await openReview(user, "Review");

    expect(within(review).getByText("Change from Scribe · 45m")).toBeTruthy();
    expect(within(review).queryByText(/^New skill from/)).toBeNull();
    await accept(user, review);
    await findNotice("Accepted");
  });
});
