import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdDrawing } from "./diff-drawing-gate";
import {
  SkillStoreShell,
  answered,
  byBot,
  bySource,
  byPerson,
  cellsOf,
  diffLines,
  findListRow,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  needsApprovalRowOf,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type Place,
  type WaitingChange,
  openNeedsApproval,
  openPageTab,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});
vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () => ({ hosts: [] }),
  }),
);

afterEach(unmountSkillsPage);

const TEN_MINUTES_AGO = minutesAgo(10);

function skillWith(
  waiting: readonly WaitingChange[],
  fields: Partial<ListedSkill>,
): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: "v1",
    inUse: {
      version: "v1",
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: TEN_MINUTES_AGO,
    },
    waiting,
    ...fields,
  });
}

const CHANGE = waitingChange({
  version: "w1",
  name: "notes",
  reason: "Tightened the steps.",
  by: byBot("Scribe"),
});

function shellWaiting(
  waiting: readonly WaitingChange[],
  fields: Partial<ListedSkill>,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skillWith(waiting, fields)];
  shell.addVersion(
    "v1",
    { "SKILL.md": "old line\n", "same.txt": "unchanged\n" },
    {},
  );
  for (const change of waiting) {
    shell.addVersion(
      change.version,
      { "SKILL.md": "new line\n", "same.txt": "unchanged\n" },
      { name: change.name, gone: change.gone },
    );
  }
  return shell;
}

async function openReview(user: UserEvent): Promise<HTMLElement> {
  // The skill with the newest change is on top of Needs approval.
  const strip = await openNeedsApproval();
  await user.click(needsApprovalRowButtons(strip, false)[0]);
  return screen.findByRole("dialog");
}

/** Both decisions can be pressed: neither is off, nor waits for the next review. */
function expectDecidable(review: HTMLElement): Promise<void> {
  return waitFor(() => {
    for (const name of ["Approve", "Decline"]) {
      const button = within(review).getByRole("button", { name });
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button.hasAttribute("aria-disabled")).toBe(false);
    }
  });
}

describe("the review of a change", () => {
  it("names the skill, who asked and why, and shows Now against Proposed with only the files that differ", async () => {
    const shell = shellWaiting([CHANGE], {});
    shell.addVersion(
      "w1",
      {
        "SKILL.md": "new line\n",
        "same.txt": "unchanged\n",
        "extra.txt": "added file\n",
      },
      { name: "notes" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(
      review.classList.contains(
        "sm:max-w-[min(92vw,52rem,var(--safe-area-width))]",
      ),
    ).toBe(true);
    expect(
      review.classList.contains(
        "h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))]",
      ),
    ).toBe(true);
    expect(
      [...review.classList].filter(
        (name) =>
          /(^|:)(min|max)-h-/.test(name) &&
          name !== "min-h-0" &&
          name !==
            "max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom))]",
      ),
    ).toEqual([]);
    expect(within(review).getByText("notes")).toBeTruthy();
    expect(within(review).getByText(/^Change from Scribe/)).toBeTruthy();
    expect(within(review).getByText("Tightened the steps.")).toBeTruthy();
    expect(await within(review).findByText("Now")).toBeTruthy();
    expect(within(review).getByText("Proposed")).toBeTruthy();
    expect(
      within(review).queryByRole("button", { name: "same.txt" }),
    ).toBeNull();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["old line"],
        added: ["new line"],
      });
    });

    await user.click(within(review).getByRole("button", { name: "extra.txt" }));

    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: [], added: ["added file"] });
    });
  });

  it("shows a new skill to read, not against an empty Now", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        skillId: "brand-new",
        owner: { kind: "team", name: "Acme" },
        mode: "supervised",
        reviewer: true,
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w-new", name: "brand-new" })],
      },
    ];
    shell.addVersion(
      "w-new",
      { "SKILL.md": "all new\n" },
      { name: "brand-new" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(await within(review).findByText("all new")).toBeTruthy();
    expect(within(review).queryByText("Now")).toBeNull();
    expect(within(review).queryByText("Proposed")).toBeNull();
    expect(within(review).queryByTestId("diff-patch")).toBeNull();
  });

  it("says in one line that a waiting deletion deletes the skill, and shows its files as removed", async () => {
    const shell = shellWaiting(
      [waitingChange({ version: "w1", name: "notes", gone: true })],
      {},
    );
    shell.addVersion(
      "w1",
      { "SKILL.md": "old line\n", "same.txt": "unchanged\n" },
      { name: "notes", gone: true },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(within(review).getByText("Deletion from Scribe")).toBeTruthy();
    expect(await within(review).findByText("Deletes this skill.")).toBeTruthy();
    await waitFor(() => {
      expect(diffLines().removed).toContain("old line");
    });
    expect(diffLines().added).toEqual([]);
  });

  it("says when a change renames the skill or moves who gets it, sharing one line when both", async () => {
    const bot: Place = { kind: "bot", chatId: "chat-scribe", name: "Scribe" };
    const shell = shellWaiting(
      [waitingChange({ version: "w1", name: "renamed" })],
      {},
    );
    shell.addVersion(
      "w1",
      { "SKILL.md": "old line\n", "same.txt": "unchanged\n" },
      { name: "renamed", places: [bot] },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(
      await within(review).findByText(
        "Renames it to renamed. Moves it from All of Acme to Only Scribe.",
      ),
    ).toBeTruthy();
  });

  describe("where the change would apply, in the header", () => {
    /** The header beside the skill's name, where the byline and the reach chip stand. */
    function headerOf(review: HTMLElement): HTMLElement {
      const header = within(review).getByRole("heading", {
        name: "notes",
      }).parentElement;
      if (header === null) throw new Error("the title stands in a header");
      return header;
    }

    it.each([
      {
        title: "one bot",
        places: [{ kind: "bot", chatId: "chat-scribe", name: "Scribe" }],
        chip: "Only Scribe",
      },
      {
        title: "the whole environment",
        places: [{ kind: "environment" }],
        chip: "All of Acme",
      },
    ] satisfies readonly {
      readonly title: string;
      readonly places: readonly Place[];
      readonly chip: string;
    }[])(
      "shows a change for $title as $chip beside who asked",
      async ({ places, chip }) => {
        const shell = shellWaiting(
          [waitingChange({ version: "w1", name: "notes", places })],
          {},
        );
        mountSkillsPage(shell, "team", "admin");
        const user = userEvent.setup();

        const review = await openReview(user);

        const header = headerOf(review);
        expect(within(header).getByText(/^Change from Scribe/)).toBeTruthy();
        expect(within(header).getByText(chip)).toBeTruthy();
      },
    );

    it("shows no chip for a change that names no place", async () => {
      const shell = shellWaiting(
        [waitingChange({ version: "w1", name: "notes", places: [] })],
        {},
      );
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const review = await openReview(user);

      const header = headerOf(review);
      expect(within(header).getByText(/^Change from Scribe/)).toBeTruthy();
      expect(
        within(header).queryByText(/^(Only |All of )| and Personal$/),
      ).toBeNull();
    });

    describe("of a request that takes a copy in use away", () => {
      const SCRIBE: Place = {
        kind: "bot",
        chatId: "chat-scribe",
        name: "Scribe",
      };

      /** The skill in use at Scribe alone, with a request filed for the whole environment. */
      function inUseForScribe(request: WaitingChange): SkillStoreShell {
        return shellWaiting([request], {
          inUse: {
            version: "v1",
            name: "notes",
            description: null,
            places: [SCRIBE],
            changedAt: TEN_MINUTES_AGO,
          },
        });
      }

      it("shows where the copy it removes applies for a request that deletes the skill", async () => {
        const shell = inUseForScribe(
          waitingChange({
            version: "w1",
            name: "notes",
            gone: true,
            places: [{ kind: "environment" }],
          }),
        );
        mountSkillsPage(shell, "team", "admin");
        const user = userEvent.setup();

        const review = await openReview(user);

        const header = headerOf(review);
        expect(await within(header).findByText("Only Scribe")).toBeTruthy();
        expect(within(header).queryByText("All of Acme")).toBeNull();
        expect(
          await within(review).findByText("Deletes this skill."),
        ).toBeTruthy();
      });
    });
  });

  it("offers the same view without a decision to anyone who does not review it, with the rename line and not the decision notes", async () => {
    const shell = shellWaiting(
      [waitingChange({ version: "w1", name: "renamed" })],
      { reviewer: false },
    );
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(
      await within(review).findByText("Renames it to renamed."),
    ).toBeTruthy();
    expect(within(review).queryByText(/already use/)).toBeNull();
  });
});

describe("the notes before a decision", () => {
  it.each([
    {
      change: CHANGE,
      line: "Agents in Acme already use this change. Declining takes it back there.",
    },
    {
      change: {
        ...CHANGE,
        environment: { kind: "user", name: "Dana" } as const,
        by: byPerson("Dana"),
      },
      line: "Agents in Dana's Personal already use this change. Declining takes it back there.",
    },
    {
      change: {
        ...CHANGE,
        environment: { kind: "team", name: null } as const,
      },
      line: "Agents elsewhere already use this change. Declining takes it back there.",
    },
  ])(
    "says where a change not held back is already in use: $line",
    async ({ change, line }) => {
      const shell = shellWaiting([change], {});
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const review = await openReview(user);

      expect(await within(review).findByText(line)).toBeTruthy();
    },
  );

  /** What Decline takes back, beside it; none where nothing says so. */
  function takesBack(review: HTMLElement): readonly (string | null)[] {
    const decline = within(review).getByRole("button", {
      name: "Decline both",
    });
    return within(decline.parentElement ?? review)
      .queryAllByText(/already count/)
      .map((line) => line.textContent);
  }

  const UPDATE = waitingChange({
    version: "w2",
    name: "notes",
    by: bySource("acme/skills"),
    reason: "",
    at: minutesAgo(5),
  });

  it.each(["acme/skills", "Scribe"])(
    "says once, beside Decline both, that it takes back the one in use already, also on the tab of %s",
    async (tab) => {
      const shell = shellWaiting([CHANGE, UPDATE], {});
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);

      await user.click(
        within(review).getByRole("tab", { name: new RegExp(`^${tab}`) }),
      );

      await within(review).findByRole("button", {
        name: `Approve ${tab}'s`,
      });
      expect(takesBack(review)).toEqual([
        "1 of these already counts in Acme. Declining takes it back there.",
      ]);
      expect(within(review).queryByText(/already use/)).toBeNull();
    },
  );

  it("says it of two new skills that compete, and nothing where none is in use yet", async () => {
    const asked = [CHANGE, { ...CHANGE, version: "w2" }];
    const isNew = { shared: null, inUse: null };
    const user = userEvent.setup();
    mountSkillsPage(shellWaiting(asked, isNew), "team", "admin");
    let review = await openReview(user);
    await within(review).findByText(/^Why: /);
    expect(takesBack(review)).toEqual([
      "2 of these already count in Acme. Declining takes them back there.",
    ]);
    expect(within(review).queryByText(/already use/)).toBeNull();
    unmountSkillsPage();

    mountSkillsPage(
      shellWaiting(asked, { ...isNew, mode: "supervised" }),
      "team",
      "admin",
    );
    review = await openReview(user);
    await within(review).findByText(/^Why: /);
    expect(takesBack(review)).toEqual([]);
  });

  it("says nothing of use where the skill is supervised, because the change is used nowhere", async () => {
    const shell = shellWaiting([CHANGE], { mode: "supervised" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    await expectDecidable(review);
    expect(within(review).queryByText(/already use/)).toBeNull();
  });

  it.each([
    {
      made: { kind: "team", name: "Acme" } as const,
      line: "Deleted in Acme. Declining restores it there.",
    },
    {
      made: { kind: "user", name: "Dana" } as const,
      line: "Deleted in Dana's Personal. Declining restores it there.",
    },
    {
      made: { kind: "team", name: null } as const,
      line: "Deleted elsewhere. Declining restores it there.",
    },
  ])(
    "says where a deletion not held back already took the skill away: $line",
    async ({ made, line }) => {
      const shell = shellWaiting(
        [
          waitingChange({
            version: "w1",
            name: "notes",
            gone: true,
            environment: made,
          }),
        ],
        {},
      );
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const review = await openReview(user);

      expect(await within(review).findByText(line)).toBeTruthy();
      expect(within(review).queryByText(/already use/)).toBeNull();
    },
  );

  it("says nothing of a deletion or of use where a supervised skill's deletion waits", async () => {
    const shell = shellWaiting(
      [waitingChange({ version: "w1", name: "notes", gone: true })],
      { mode: "supervised" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(await within(review).findByText("Deletes this skill.")).toBeTruthy();
    expect(within(review).queryByText(/^Deleted /)).toBeNull();
    expect(within(review).queryByText(/already use/)).toBeNull();
  });

  it.each([
    {
      others: 1,
      line: "Approving one drops the other.",
    },
    {
      others: 2,
      line: "Approving one drops the others.",
    },
  ])(
    "says before the click that $others other change(s) are dropped when accepting one",
    async ({ others, line }) => {
      const changes = Array.from({ length: others + 1 }, (_, index) =>
        waitingChange({
          version: `w${String(index + 1)}`,
          name: "notes",
          at: minutesAgo(60 - index),
        }),
      );
      const shell = shellWaiting(changes, { mode: "supervised" });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const review = await openReview(user);

      expect(within(review).getByText(line)).toBeTruthy();
      expect(within(review).queryByText(/Either choice drops/)).toBeNull();
    },
  );

  it("says nothing of others when only this change waits", async () => {
    const shell = shellWaiting([CHANGE], { mode: "supervised" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(within(review).queryByText(/Accepting one drops/)).toBeNull();
    expect(within(review).queryByText(/Either choice drops/)).toBeNull();
  });
});

describe("deciding", () => {
  function twoChanges(): WaitingChange[] {
    return [
      waitingChange({ version: "w1", name: "notes", at: minutesAgo(60) }),
      waitingChange({ version: "w2", name: "notes", at: minutesAgo(30) }),
    ];
  }

  it("accepts the active competing tab, naming every waiting version as replaced, and the page then shows it in use with nothing waiting", async () => {
    const shell = shellWaiting(twoChanges(), { mode: "supervised" });
    shell.onWrite = () => {
      shell.skills = [
        skillWith([], {
          mode: "supervised",
          shared: "w2",
          inUse: {
            version: "w2",
            name: "notes",
            description: null,
            places: [{ kind: "environment" }],
            changedAt: Date.now(),
          },
        }),
      ];
      return answered({ outcome: "live", skillId: "notes", version: "w2" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    const accept = await waitFor(() => {
      const found = within(review).getByRole("button", {
        name: "Approve Scribe's",
      });
      if (found.hasAttribute("disabled")) throw new Error("Accept is off");
      return found;
    });

    await user.click(accept);

    await findNotice("Approved");
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "notes",
        base: "v1",
        replaced: ["w1", "w2"],
        result: { version: "w2" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    await waitFor(() => {
      expect(screen.getByText("Nothing to approve.")).toBeTruthy();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await openPageTab("Shared");
    const row = await findListRow("notes");
    expect(within(row).queryByText("A change needs approval.")).toBeNull();
    expect(
      screen.queryByText("This changed while you were looking."),
    ).toBeNull();
  });

  it("declines both by naming the shared version, and leaves nothing waiting on the row", async () => {
    const shell = shellWaiting(twoChanges(), { mode: "supervised" });
    shell.onWrite = () => {
      shell.skills = [skillWith([], { mode: "supervised" })];
      return answered({ outcome: "live", skillId: "notes", version: "v1" });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    const decline = await waitFor(() => {
      const found = within(review).getByRole("button", {
        name: "Decline both",
      });
      if (found.hasAttribute("disabled")) throw new Error("Decline is off");
      return found;
    });
    await user.click(decline);

    await findNotice("Declined");
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "notes",
        base: "v1",
        replaced: ["w1", "w2"],
        result: { version: "v1" },
        reason: "Declined",
        mode: null,
      },
    ]);
    await waitFor(() => {
      expect(screen.getByText("Nothing to approve.")).toBeTruthy();
    });
    await openPageTab("Shared");
    const row = await findListRow("notes");
    expect(within(row).queryByText("A change needs approval.")).toBeNull();
  });

  it("declines a new skill that was never shared by saying it is gone", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      {
        skillId: "brand-new",
        owner: { kind: "team", name: "Acme" },
        mode: "supervised",
        reviewer: true,
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w-new", name: "brand-new" })],
      },
    ];
    shell.addVersion(
      "w-new",
      { "SKILL.md": "all new\n" },
      { name: "brand-new" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);

    await expectDecidable(review);
    await user.click(within(review).getByRole("button", { name: "Decline" }));

    await findNotice("Declined. brand-new is not added.");
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "brand-new",
        base: null,
        replaced: ["w-new"],
        result: { gone: true },
        reason: "Declined",
        mode: null,
      },
    ]);
  });

  it.each([
    {
      decision: "Approve",
      result: "w1",
      reason: "Accepted",
      notice: "Approved",
    },
    {
      decision: "Decline",
      result: "v1",
      reason: "Declined",
      notice: "Declined",
    },
  ] as const)(
    "still lets an admin $decision a change that was waiting when the skill was set to Frozen",
    async ({ decision, result, reason, notice }) => {
      const shell = shellWaiting([CHANGE], { mode: "frozen" });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);

      await expectDecidable(review);
      await user.click(within(review).getByRole("button", { name: decision }));

      await findNotice(notice);
      expect(shell.writes()).toEqual([
        {
          kind: "reconcile",
          skillId: "notes",
          base: "v1",
          replaced: ["w1"],
          result: { version: result },
          reason,
          mode: null,
        },
      ]);
    },
  );

  it("cannot be decided while the change is still being read, and can once it is shown", async () => {
    const shell = shellWaiting([CHANGE], { mode: "supervised" });
    const release = shell.hold("version");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(
      within(review)
        .getByRole("button", { name: "Approve" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);

    release();

    await waitFor(() => {
      expect(
        within(review)
          .getByRole("button", { name: "Approve" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("cannot be decided while the comparison is read but not yet drawn, and can once it is", async () => {
    const shell = shellWaiting([CHANGE], { mode: "supervised" });
    const draw = holdDrawing();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);
    // The comparison is on its way to the screen: its headings and text are in place, the painting is not.
    await within(review).findByText("Proposed");
    await waitFor(() => {
      expect(diffLines().added).toEqual(["new line"]);
    });

    expect(
      within(review)
        .getByRole("button", { name: "Approve" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);

    draw();

    await waitFor(() => {
      expect(
        within(review)
          .getByRole("button", { name: "Approve" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("keeps the proposal open but cannot be decided while the changed shared copy's files are read and not yet drawn, and can once they are", async () => {
    const shell = shellWaiting([CHANGE], { mode: "supervised" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    const decision = (name: "Approve" | "Decline") =>
      within(review).getByRole("button", { name });
    await expectDecidable(review);

    // The shared copy changes in the observed list; its new bytes are not
    // answered until the test lets them.
    shell.addVersion(
      "v2",
      { "SKILL.md": "changed line\n", "same.txt": "unchanged\n" },
      {},
    );
    shell.skills = [
      skillWith([CHANGE], {
        mode: "supervised",
        shared: "v2",
        inUse: {
          version: "v2",
          name: "notes",
          description: null,
          places: [{ kind: "environment" }],
          changedAt: Date.now(),
        },
      }),
    ];
    const filesCallsBefore = shell.callsTo("files").length;
    const release = shell.hold("files");
    fireEvent(window, new Event("focus"));
    await waitFor(() => {
      expect(shell.callsTo("files").length).toBeGreaterThan(filesCallsBefore);
    });

    // The comparison before stays on screen until the new one is drawn.
    expect(diffLines()).toEqual({
      removed: ["old line"],
      added: ["new line"],
    });
    for (const name of ["Approve", "Decline"] as const) {
      expect(decision(name).getAttribute("aria-disabled")).toBe("true");
      await user.click(decision(name));
    }
    expect(shell.writes()).toEqual([]);

    release();

    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["changed line"],
        added: ["new line"],
      });
    });
    await expectDecidable(review);
    await user.click(decision("Approve"));
    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    expect(shell.writes()[0]).toMatchObject({ base: "v2", replaced: ["w1"] });
  });

  it.each([
    ["one change waits", [CHANGE]],
    ["two changes wait", twoChanges()],
  ])(
    "reads an open review's change again once the shared version moves under its id, while %s",
    async (_waiting, changes) => {
      const shell = shellWaiting(changes, { mode: "auto_update" });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      await openReview(user);
      await waitFor(() => {
        expect(diffLines()).toEqual({
          removed: ["old line"],
          added: ["new line"],
        });
      });

      // The source moved on: a new shared version, and the waiting change
      // given other text under the id it has.
      shell.addVersion(
        "v2",
        { "SKILL.md": "pushed line\n", "same.txt": "unchanged\n" },
        {},
      );
      for (const change of changes) {
        shell.addVersion(
          change.version,
          { "SKILL.md": "rewritten line\n", "same.txt": "unchanged\n" },
          { name: change.name },
        );
      }
      shell.skills = [
        skillWith(changes, {
          mode: "auto_update",
          shared: "v2",
          inUse: {
            version: "v2",
            name: "notes",
            description: null,
            places: [{ kind: "environment" }],
            changedAt: Date.now(),
          },
        }),
      ];
      fireEvent(window, new Event("focus"));

      await waitFor(() => {
        expect(diffLines()).toEqual({
          removed: ["pushed line"],
          added: ["rewritten line"],
        });
      });
    },
  );

  describe("when what there is to see is not a drawn diff", () => {
    it("can be decided for a change that only renames the skill", async () => {
      const shell = new SkillStoreShell();
      shell.skills = [
        skillWith([waitingChange({ version: "w1", name: "renamed" })], {
          mode: "supervised",
        }),
      ];
      shell.addVersion("v1", { "SKILL.md": "same\n" }, {});
      shell.addVersion("w1", { "SKILL.md": "same\n" }, { name: "renamed" });
      holdDrawing();
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const review = await openReview(user);

      expect(
        await within(review).findByText("Renames it to renamed."),
      ).toBeTruthy();
      await expectDecidable(review);
    });

    it("can be decided for a change that only moves where the skill applies", async () => {
      const bot: Place = { kind: "bot", chatId: "chat-scribe", name: "Scribe" };
      const shell = new SkillStoreShell();
      shell.skills = [
        skillWith([waitingChange({ version: "w1", name: "notes" })], {
          mode: "supervised",
        }),
      ];
      shell.addVersion("v1", { "SKILL.md": "same\n" }, {});
      shell.addVersion("w1", { "SKILL.md": "same\n" }, { places: [bot] });
      holdDrawing();
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const review = await openReview(user);

      expect(
        await within(review).findByText(
          "Moves it from All of Acme to Only Scribe.",
        ),
      ).toBeTruthy();
      await expectDecidable(review);
    });

    it("can be decided for a change with no difference at all, once it says so", async () => {
      const shell = new SkillStoreShell();
      shell.skills = [
        skillWith([waitingChange({ version: "w1", name: "notes" })], {
          mode: "supervised",
        }),
      ];
      shell.addVersion("v1", { "SKILL.md": "same\n" }, {});
      shell.addVersion("w1", { "SKILL.md": "same\n" }, {});
      holdDrawing();
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const review = await openReview(user);

      expect(await within(review).findByText("No changes.")).toBeTruthy();
      await expectDecidable(review);
    });

    it("can be decided when the only file that differs has no preview", async () => {
      const shell = new SkillStoreShell();
      shell.skills = [
        skillWith([waitingChange({ version: "w1", name: "notes" })], {
          mode: "supervised",
        }),
      ];
      shell.addVersion(
        "v1",
        { "SKILL.md": "same\n", "logo.bin": "\u0000\u0001" },
        {},
      );
      shell.addVersion(
        "w1",
        { "SKILL.md": "same\n", "logo.bin": "\u0000\u0002" },
        {},
      );
      holdDrawing();
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const review = await openReview(user);

      expect(
        await within(review).findByText("No preview for this file."),
      ).toBeTruthy();
      await expectDecidable(review);
    });
  });

  describe("on a change of who gets the skill alone", () => {
    const SCRIBE: Place = {
      kind: "bot",
      chatId: "chat-scribe",
      name: "Scribe",
    };
    const FILES = { "SKILL.md": "Write them down.\n", "short.md": "Short.\n" };
    const MOVED = "Moves it from All of Acme to Only Scribe.";

    function shellMoving(others: readonly WaitingChange[]): SkillStoreShell {
      const move = waitingChange({ version: "w1", name: "notes" });
      const shell = shellWaiting([move, ...others], { mode: "supervised" });
      shell.addVersion("v1", FILES, {});
      shell.addVersion("w1", FILES, { places: [SCRIBE] });
      return shell;
    }

    function decisionsAreOff(review: HTMLElement): boolean {
      return ["Approve", "Decline"].every((name) =>
        within(review).getByRole("button", { name }).hasAttribute("disabled"),
      );
    }

    it("shows the skill's files under what it says, and cannot be decided until they are read", async () => {
      const shell = shellMoving([]);
      const release = shell.hold("files");
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);
      const sentence = await within(review).findByText(MOVED);
      expect(decisionsAreOff(review)).toBe(true);

      release();

      const text = await within(review).findByText("Write them down.");
      expect(sentence.compareDocumentPosition(text)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
      await expectDecidable(review);
      await user.click(
        within(review).getByRole("button", { name: "short.md" }),
      );
      expect(await within(review).findByText("Short.")).toBeTruthy();
    });

    it("cannot be decided when they could not be read, and Retry reads them again", async () => {
      const shell = shellMoving([]);
      shell.failing.set("files", { kind: "no_response" });
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);
      const retry = await within(review).findByRole("button", {
        name: "Retry",
      });
      expect(
        within(review).getByText("Couldn't read this skill."),
      ).toBeTruthy();
      expect(decisionsAreOff(review)).toBe(true);

      shell.failing.delete("files");
      await user.click(retry);

      expect(await within(review).findByText("Write them down.")).toBeTruthy();
      await expectDecidable(review);
    });

    it("shows them beside a competing change to the text too", async () => {
      const edit = waitingChange({
        version: "w2",
        name: "notes",
        by: byPerson("Dana"),
        at: minutesAgo(5),
      });
      const shell = shellMoving([edit]);
      shell.addVersion("w2", { ...FILES, "SKILL.md": "Type them up.\n" }, {});
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user);
      await within(review).findByTestId("diff-patch");
      expect(within(review).queryByText(MOVED)).toBeNull();

      await user.click(within(review).getByRole("tab", { name: /Scribe/ }));

      expect(await within(review).findByText(MOVED)).toBeTruthy();
      expect(await within(review).findByText("Write them down.")).toBeTruthy();
      expect(within(review).queryByTestId("diff-patch")).toBeNull();
      await waitFor(() =>
        expect(
          within(review)
            .getByRole("button", { name: "Approve Scribe's" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
    });
  });

  it("cannot be decided when the change could not be read, and Retry reads it again", async () => {
    const shell = shellWaiting([CHANGE], { mode: "supervised" });
    shell.failing.set("version", { kind: "no_response" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const review = await openReview(user);

    expect(
      await within(review).findByText("Couldn't read this change."),
    ).toBeTruthy();
    expect(
      within(review)
        .getByRole("button", { name: "Approve" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);

    shell.failing.delete("version");
    await user.click(within(review).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(
        within(review)
          .getByRole("button", { name: "Approve" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
  });

  it("keeps Accept and Decline off after Retry until the new comparison is drawn", async () => {
    const shell = shellWaiting([CHANGE], { mode: "supervised" });
    shell.failing.set("version", { kind: "no_response" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user);
    expect(
      await within(review).findByText("Couldn't read this change."),
    ).toBeTruthy();
    const releaseDrawing = holdDrawing();
    shell.failing.delete("version");

    await user.click(within(review).getByRole("button", { name: "Retry" }));

    expect(await within(review).findByTestId("diff-patch")).toBeTruthy();
    expect(
      within(review)
        .getByRole("button", { name: "Approve" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);

    releaseDrawing();

    await waitFor(() => {
      expect(
        within(review)
          .getByRole("button", { name: "Approve" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      within(review)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
});

describe("an update from the repository a skill was imported from", () => {
  it("reads the repository as who asked in its row and review, without saying the change is in use", async () => {
    const shell = shellWaiting(
      [
        waitingChange({
          version: "w1",
          name: "notes",
          by: bySource("acme/skills"),
        }),
      ],
      { source: { kind: "repo", label: "acme/skills" } },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const table = await openNeedsApproval();
    expect(cellsOf(needsApprovalRowOf(table, "notes"))).toEqual([
      "",
      "notes",
      "Update",
      "acme/skills",
      "Every agent in Acme.",
      "30m",
    ]);

    await user.click(needsApprovalRowButton(table, "notes", false));

    await screen.findByText(/^Update from acme\/skills/);
    expect(screen.queryByText(/already use/)).toBeNull();
  });
});
