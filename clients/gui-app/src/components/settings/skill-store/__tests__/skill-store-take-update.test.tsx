import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  answered,
  byBot,
  bySource,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  noticeIsShown,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const REPOSITORY = "acme/skills";
const UPDATE_LINE = "acme/skills has an update.";

/** The repository's newer text, waiting on the imported skill. */
const UPDATE = waitingChange({
  version: "upstream",
  name: "notes",
  by: bySource(REPOSITORY),
});
/** A bot's change waiting on the same skill, which taking the update must not settle. */
const PROPOSAL = waitingChange({
  version: "scribes",
  name: "notes",
  by: byBot("Scribe"),
});

/** A skill imported from a branch, at `notes-v1`, with the update waiting. */
function importedSkill(fields: Partial<ListedSkill>): ListedSkill {
  return listedSkill({
    skillId: "notes",
    mode: "supervised",
    source: {
      label: REPOSITORY,
      home: "traycer",
      refKind: "branch",
      ref: "main",
      commitSha: "4f2a9c1000000000000000000000000000000000",
      subpath: "",
      settled: "notes-v1",
    },
    waiting: [UPDATE],
    ...fields,
  });
}

function shellWithSkill(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.reviewer = skill.reviewer;
  for (const [version, text] of [
    ["notes-v1", "# Old notes\n"],
    ["upstream", "# New notes\n"],
    ["scribes", "# Scribe's notes\n"],
  ])
    shell.addVersion(version, { "SKILL.md": text }, { name: "notes" });
  shell.histories.set("notes", [
    historyVersion({ version: "notes-v1", reason: "Imported" }),
  ]);
  return shell;
}

async function openNotes(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("notes"));
  return screen.findByRole("dialog", { name: "notes" });
}

const takeUpdateIn = (dialog: HTMLElement): HTMLElement | null =>
  within(dialog).queryByRole("button", { name: "Take update" });

describe("an update on an imported skill that was not changed here", () => {
  it("is taken in one press when nothing else waits: the text is the repository's, History has it and the line goes", async () => {
    const shell = shellWithSkill(importedSkill({}));
    shell.onWrite = () => {
      shell.skills = [
        importedSkill({
          shared: "upstream",
          inUse: {
            version: "upstream",
            name: "notes",
            description: null,
            places: [{ kind: "environment" }],
            changedAt: minutesAgo(1),
          },
          waiting: [],
        }),
      ];
      shell.histories.set("notes", [
        ...(shell.histories.get("notes") ?? []),
        historyVersion({
          version: "upstream",
          reason: "Updated from acme/skills",
          by: bySource(REPOSITORY),
        }),
      ]);
      return answered({
        outcome: "live",
        skillId: "notes",
        version: "upstream",
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await within(dialog).findByRole("button", { name: /Imported/ });
    expect(within(dialog).getByText(UPDATE_LINE)).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Review" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "View" })).toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: "Take update" }),
    );

    await findNotice("Updated");
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "notes",
        base: "notes-v1",
        replaced: ["upstream"],
        result: { version: "upstream" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    await waitFor(() =>
      expect(within(dialog).queryByText(UPDATE_LINE)).toBeNull(),
    );
    expect(takeUpdateIn(dialog)).toBeNull();
    await within(dialog).findByRole("button", {
      name: /Updated from acme\/skills/,
    });
    await user.click(within(dialog).getByRole("tab", { name: "Skill" }));
    await within(dialog).findByRole("heading", { name: "New notes" });
  });
});

describe("an update with something for the person to look at first", () => {
  it.each([
    {
      case: "a bot's proposal waits after the update",
      fields: { waiting: [UPDATE, PROPOSAL] },
      line: UPDATE_LINE,
      opens: "2 changes need approval",
    },
    {
      case: "a bot's proposal waited before the update",
      fields: { waiting: [PROPOSAL, UPDATE] },
      line: "Scribe wants to edit this.",
      opens: "2 changes need approval",
    },
    {
      case: "the skill was changed here",
      fields: { customized: true },
      line: UPDATE_LINE,
      opens: "Keep yours",
    },
  ])(
    "offers Review, never Take update, when $case",
    async ({ fields, line, opens }) => {
      const shell = shellWithSkill(importedSkill(fields));
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openNotes(user);

      expect(within(dialog).getByText(line)).toBeTruthy();
      expect(takeUpdateIn(dialog)).toBeNull();
      await user.click(within(dialog).getByRole("button", { name: "Review" }));

      expect(await screen.findByText(opens)).toBeTruthy();
      expect(shell.writes()).toEqual([]);
    },
  );

  it("shows a member View, and no way to take the update", async () => {
    mountSkillsPage(
      shellWithSkill(importedSkill({ reviewer: false })),
      "team",
      "editor",
    );
    const user = userEvent.setup();
    const dialog = await openNotes(user);

    expect(within(dialog).getByText(UPDATE_LINE)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "View" })).toBeTruthy();
    expect(takeUpdateIn(dialog)).toBeNull();
  });

  it("turns Take update into Review when a bot's proposal arrives while the skill is open", async () => {
    const shell = shellWithSkill(importedSkill({}));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);
    expect(takeUpdateIn(dialog)).not.toBeNull();

    shell.skills = [importedSkill({ waiting: [UPDATE, PROPOSAL] })];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => expect(takeUpdateIn(dialog)).toBeNull());
    expect(within(dialog).getByRole("button", { name: "Review" })).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("keeps a proposal that arrived before the press: the store refuses the press as stale, and the person is left to review both", async () => {
    const shell = shellWithSkill(importedSkill({}));
    shell.onWrite = () => {
      shell.skills = [importedSkill({ waiting: [UPDATE, PROPOSAL] })];
      return {
        status: 409,
        body: { outcome: "stale", skillId: "notes", version: "notes-v1" },
      };
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openNotes(user);

    await user.click(
      within(dialog).getByRole("button", { name: "Take update" }),
    );

    await findNotice("This changed while you were looking.");
    await waitFor(() => expect(takeUpdateIn(dialog)).toBeNull());
    expect(within(dialog).getByRole("button", { name: "Review" })).toBeTruthy();
    // It named only the update it showed, so it settled nothing else.
    expect(shell.writes()).toHaveLength(1);
    expect(shell.writes()[0]?.replaced).toEqual(["upstream"]);
  });
});

describe("a review opened from the skill", () => {
  async function openReviewOf(
    shell: SkillStoreShell,
    user: UserEvent,
  ): Promise<HTMLElement> {
    mountSkillsPage(shell, "team", "admin");
    const dialog = await openNotes(user);
    await user.click(within(dialog).getByRole("button", { name: "Review" }));
    await screen.findByRole("button", { name: /^(Approve|Delete it)$/ });
    return screen.getByRole("dialog");
  }

  it("goes back to the skill when it is closed", async () => {
    const user = userEvent.setup();
    const review = await openReviewOf(
      shellWithSkill(importedSkill({ waiting: [PROPOSAL] })),
      user,
    );

    await user.click(within(review).getByRole("button", { name: "Close" }));

    const dialog = await screen.findByRole("dialog", { name: "notes" });
    expect(within(dialog).getByRole("tab", { name: "History" })).toBeTruthy();
  });

  it("goes back to the skill once its last change is accepted", async () => {
    const shell = shellWithSkill(importedSkill({ waiting: [PROPOSAL] }));
    shell.onWrite = () => {
      shell.skills = [importedSkill({ waiting: [] })];
      return answered({
        outcome: "live",
        skillId: "notes",
        version: "scribes",
      });
    };
    const user = userEvent.setup();
    const review = await openReviewOf(shell, user);

    await user.click(within(review).getByRole("button", { name: "Approve" }));

    await findNotice("Accepted");
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    expect(within(dialog).getByRole("tab", { name: "History" })).toBeTruthy();
  });

  it("closes on the page when the decision took the skill away", async () => {
    const removal: ListedSkill = importedSkill({
      waiting: [{ ...PROPOSAL, gone: true }],
    });
    const shell = shellWithSkill(removal);
    shell.onWrite = () => {
      shell.skills = [];
      return answered({
        outcome: "live",
        skillId: "notes",
        version: "scribes",
      });
    };
    const user = userEvent.setup();
    const review = await openReviewOf(shell, user);

    await user.click(within(review).getByRole("button", { name: "Delete it" }));

    await findNotice("Accepted");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });
});
