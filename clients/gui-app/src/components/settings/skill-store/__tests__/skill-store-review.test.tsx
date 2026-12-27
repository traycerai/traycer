import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SkillStoreShell,
  bySource,
  byPerson,
  cellsOf,
  diffLines,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowOf,
  unmountSkillsPage,
  waitingChange,
  type Place,
  type WaitingChange,
  openNeedsApproval,
} from "./skill-store-test-support";
import {
  TEN_MINUTES_AGO,
  CHANGE,
  shellWaiting,
  openReview,
  expectDecidable,
} from "./skill-store-review-test-support";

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
