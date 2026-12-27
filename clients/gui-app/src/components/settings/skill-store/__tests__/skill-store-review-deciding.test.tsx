import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { holdDrawing } from "./diff-drawing-gate";
import {
  SkillStoreShell,
  answered,
  byPerson,
  diffLines,
  findListRow,
  findNotice,
  minutesAgo,
  mountSkillsPage,
  unmountSkillsPage,
  waitingChange,
  type Place,
  type WaitingChange,
  openPageTab,
} from "./skill-store-test-support";
import {
  skillWith,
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
