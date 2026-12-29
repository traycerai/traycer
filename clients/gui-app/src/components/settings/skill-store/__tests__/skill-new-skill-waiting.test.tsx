import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  byBot,
  chooseMode,
  findListRow,
  findNotice,
  labeledModeSelectOf,
  listedSkill,
  minutesAgo,
  modeTooltipTriggerOf,
  modeValue,
  mountSkillsPage,
  needsApprovalRowButtons,
  openNeedsApproval,
  openPageTab,
  tooltipOf,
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

describe("Needs approval with nothing in it", () => {
  const NEW_ONES_WAIT = /So do their new skills\.$/;

  function mountEmpty(
    set: Pick<SkillStoreShell, "newSkillsMode" | "newSkillsIn">,
  ): void {
    const shell = new SkillStoreShell();
    shell.newSkillsMode = set.newSkillsMode;
    shell.newSkillsIn = set.newSkillsIn;
    mountSkillsPage(shell, "team", "admin");
  }

  it("says what waits here, new skills too while they start Supervised, and takes the keyboard to Sources, where that is set", async () => {
    mountEmpty({ newSkillsMode: "supervised", newSkillsIn: null });
    await openPageTab("Needs approval");
    expect(await screen.findByText(NEW_ONES_WAIT)).toBeTruthy();

    screen.getByRole("button", { name: "How new skills start" }).focus();
    await userEvent.setup().keyboard("{Enter}");

    const sources = screen.getByRole("tab", { name: "Sources" });
    expect(sources.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(sources);
  });

  it.each([
    {
      how: "start Self-evolving",
      set: { newSkillsMode: "self_evolving", newSkillsIn: null },
    },
    {
      how: "become pull requests",
      set: {
        newSkillsMode: "supervised",
        newSkillsIn: { sourceId: "source-1" },
      },
    },
  ] as const)(
    "does not say that new skills wait while they $how",
    async ({ set }) => {
      mountEmpty(set);
      await openPageTab("Needs approval");

      expect(await screen.findByText("Nothing to approve.")).toBeTruthy();
      expect(screen.queryByText(NEW_ONES_WAIT)).toBeNull();
    },
  );
});

async function openReview(user: UserEvent): Promise<HTMLElement> {
  const strip = await openNeedsApproval();
  await user.click(needsApprovalRowButtons(strip, false)[0]);
  return screen.findByRole("dialog");
}

async function accept(user: UserEvent, review: HTMLElement): Promise<void> {
  const button = within(review).getByRole("button", { name: "Approve" });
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
    const appliesAt = text.indexOf("Who gets it");
    const onceAt = text.indexOf("Mode");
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
    const choice = labeledModeSelectOf(review, "Mode");
    expect(modeValue(choice)).toBe("Supervised");
    expect(choice.hasAttribute("disabled")).toBe(false);
    expect(
      within(review).getByRole("button", { name: "Decline" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Approve" }),
    ).toBeTruthy();
    expect(
      within(review).queryByText("Waiting for an admin of Acme."),
    ).toBeNull();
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
        name: "Mode",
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

  it("says agents can use the skill now when an admin accepts it Frozen, and the page then lists it so", async () => {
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

    await within(review).findByRole("combobox", { name: "Mode" });
    await chooseMode(user, review, "Mode", "Frozen");
    await accept(user, review);

    await findNotice("Approved. Agents can use pr-review now.");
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
    await openPageTab("Shared");
    const row = await findListRow("pr-review");
    expect(
      within(row).getByRole("combobox", { name: "Mode of pr-review" })
        .textContent,
    ).toBe("Frozen");
  });

  it("sends Self-evolving when the reviewer chooses it before Accept", async () => {
    const shell = shellWithNewSkillWaiting(true);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    await within(review).findByRole("combobox", { name: "Mode" });
    await chooseMode(user, review, "Mode", "Self-evolving");

    expect(modeValue(labeledModeSelectOf(review, "Mode"))).toBe(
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

    const status = within(review).getByText("Loading skill change");
    expect(status.getAttribute("role")).toBe("status");
    const body = review.querySelector('[aria-busy="true"]');
    expect(body).toBeInstanceOf(HTMLElement);
    if (!(body instanceof HTMLElement)) {
      throw new Error("expected a busy review body");
    }
    expect(
      within(review).queryByText("Review a pull request before it merges."),
    ).toBeNull();
    expect(within(review).queryByText("Why: Tightened the steps.")).toBeNull();
    expect(within(review).queryByText("Who gets it")).toBeNull();
    expect(within(review).queryByText("All of Acme")).toBeNull();
    expect(within(review).queryByRole("combobox", { name: "Mode" })).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "SKILL.md" }),
    ).toBeNull();
    expect(within(review).queryByText(/Read the whole diff first/)).toBeNull();
    const footer = review.querySelector('[data-slot="dialog-footer"]');
    expect(footer).toBeInstanceOf(HTMLElement);
    if (!(footer instanceof HTMLElement)) {
      throw new Error("expected the review footer to remain mounted");
    }
    const decision = (name: "Approve" | "Decline") =>
      within(footer).getByRole("button", { name });
    expect(decision("Approve").hasAttribute("disabled")).toBe(true);
    expect(decision("Decline").hasAttribute("disabled")).toBe(true);

    release();

    expect(
      await within(review).findByText(/Read the whole diff first/),
    ).toBeTruthy();
    expect(body.getAttribute("aria-busy")).toBe("false");
    // The same line, said empty once read.
    expect(status.isConnected).toBe(true);
    expect(status.textContent).toBe("");
    expect(
      within(review).getByText("Review a pull request before it merges."),
    ).toBeTruthy();
    expect(within(review).getByText("Why: Tightened the steps.")).toBeTruthy();
    expect(within(review).getByText("Who gets it")).toBeTruthy();
    expect(within(review).getByText("All of Acme")).toBeTruthy();
    expect(within(review).getByRole("combobox", { name: "Mode" })).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "SKILL.md" }),
    ).toBeTruthy();
    expect(footer.isConnected).toBe(true);
    await waitFor(() => {
      expect(decision("Approve").hasAttribute("disabled")).toBe(false);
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
          .getByRole("button", { name: "Approve" })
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
        .getByRole("button", { name: "Approve" })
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
      name: "Mode",
    });
    expect(choice.hasAttribute("disabled")).toBe(true);
    expect(modeValue(choice)).toBe("Supervised");
    const tooltipTrigger = modeTooltipTriggerOf(choice);
    if (tooltipTrigger === null) {
      throw new Error("Expected member-only tooltip trigger on Once accepted.");
    }
    expect(await tooltipOf(tooltipTrigger)).toBe("Only admins change this.");
    const waiting = within(review).getByText("Waiting for an admin of Acme.");
    const footer = waiting.parentElement;
    if (footer === null) throw new Error("The waiting line has no footer.");
    expect(within(footer).getByRole("button", { name: "Close" })).toBeTruthy();
    expect(
      within(review).queryByRole("button", { name: "Approve" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Decline" }),
    ).toBeNull();
  });

  it("reads as new also when the team's agents use it already, on its own mode, and says what declining takes away", async () => {
    const shell = shellWithNewSkillWaiting(true);
    const [waits] = shell.skills;
    shell.newSkillsMode = "supervised";
    shell.skills = [
      {
        ...waits,
        mode: "self_evolving",
        inUse: {
          version: "w-new",
          name: "pr-review",
          description: null,
          places: [{ kind: "all_users" }],
          changedAt: minutesAgo(45),
        },
      },
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(within(review).getByText("New skill from Scribe")).toBeTruthy();
    expect(
      await within(review).findByText(
        "Agents in Acme already use it. Declining takes it away from them.",
      ),
    ).toBeTruthy();
    expect(within(review).queryByText("Now")).toBeNull();
    expect(
      within(review).getByRole("combobox", { name: "Mode" }).textContent,
    ).toBe("Self-evolving");
    await accept(user, review);
    await findNotice("Approved");
    expect(shell.writes()).toMatchObject([
      { kind: "reconcile", mode: "self_evolving" },
    ]);
  });
});
