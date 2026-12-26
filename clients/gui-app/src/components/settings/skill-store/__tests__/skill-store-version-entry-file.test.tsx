import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_PREVIEW } from "@/components/settings/skill-store/skill-dialog-words";
import {
  answerActivity,
  clock,
  openHistory,
  openRow,
  rowSaying,
} from "./skill-activity-test-support";
import { TEAM_PICK } from "./skill-list-world";
import {
  SkillStoreShell,
  activityChange,
  activitySkill,
  diffLines,
  keepSkillReads,
  listedSkill,
  mountSkillsPage,
  mountSkillsPageForPick,
  needsApprovalRowButtons,
  openNeedsApproval,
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

/** The review of one waiting change to a skill's `SKILL.md`, from `now` to `proposed`. */
function shellWaiting(
  now: string,
  proposed: Readonly<Record<string, string>>,
): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [
    listedSkill({
      skillId: "notes",
      shared: "v1",
      inUse: {
        version: "v1",
        name: "notes",
        description: null,
        places: [{ kind: "environment" }],
        changedAt: Date.now(),
      },
      waiting: [waitingChange({ version: "w1", name: "notes" })],
    }),
  ];
  shell.addVersion("v1", { "SKILL.md": now }, {});
  shell.addVersion("w1", proposed, {});
  return shell;
}

async function openReview(
  shell: SkillStoreShell,
  user: UserEvent,
): Promise<HTMLElement> {
  keepSkillReads(mountSkillsPage(shell, "team", "admin").harness);
  const strip = await openNeedsApproval();
  await user.click(needsApprovalRowButtons(strip, false)[0]);
  return screen.findByRole("dialog");
}

describe("a version that brings its SKILL.md", () => {
  it("is drawn in a History row's change, on both sides, with no file asked for", async () => {
    const shell = new SkillStoreShell();
    shell.entryFile = "sent";
    shell.addVersion("made", { "SKILL.md": "first steps" }, {});
    shell.addVersion("edited", { "SKILL.md": "better steps" }, {});
    const { readAt, at } = clock();
    answerActivity(shell, {
      readAt,
      seenUpTo: readAt,
      skills: [
        activitySkill({
          skillId: "release",
          now: "edited",
          changes: [
            activityChange({ at: at(5), version: "edited", before: "made" }),
          ],
        }),
      ],
      pullRequests: [],
    });
    keepSkillReads(
      mountSkillsPageForPick(shell, TEAM_PICK, "admin", {}).harness,
    );
    const user = userEvent.setup();
    const table = await openHistory(user);

    const dialog = await openRow(user, rowSaying(table, "Edited"));
    await within(dialog).findByTestId("diff-patch");

    expect(diffLines()).toEqual({
      removed: ["first steps"],
      added: ["better steps"],
    });
    expect(shell.textsAsked()).toEqual([]);
  });

  it("is drawn in the review box with no file asked for, and another changed file is still asked for", async () => {
    const shell = shellWaiting("old line\n", {
      "SKILL.md": "new line\n",
      "extra.txt": "added file\n",
    });
    shell.entryFile = "sent";
    const user = userEvent.setup();
    const review = await openReview(shell, user);

    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["old line"],
        added: ["new line"],
      });
    });
    expect(shell.textsAsked()).toEqual([]);

    await user.click(within(review).getByRole("button", { name: "extra.txt" }));

    await waitFor(() => {
      expect(diffLines()).toEqual({ removed: [], added: ["added file"] });
    });
    expect(shell.textsAsked()).toEqual(["added file"]);
  });

  it("says a SKILL.md that is not text has no preview, with no file asked for", async () => {
    const shell = shellWaiting("old line\n", { "SKILL.md": "\u0000\u0001" });
    shell.entryFile = "sent";
    const review = await openReview(shell, userEvent.setup());

    expect(await within(review).findByText(NO_PREVIEW)).toBeTruthy();
    expect(shell.textsAsked()).toEqual([]);
  });

  it.each([
    { from: "a server from before it was sent", entryFile: "unsent" },
    { from: "a server that could not read it", entryFile: "unread" },
  ] as const)(
    "has its SKILL.md asked for, as any file, from $from",
    async ({ entryFile }) => {
      const shell = shellWaiting("old line\n", { "SKILL.md": "new line\n" });
      shell.entryFile = entryFile;
      await openReview(shell, userEvent.setup());

      await waitFor(() => {
        expect(diffLines()).toEqual({
          removed: ["old line"],
          added: ["new line"],
        });
      });
      expect(shell.textsAsked().toSorted()).toEqual(["new line", "old line"]);
    },
  );
});
