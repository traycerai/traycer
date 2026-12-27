import { notifyManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
  type SkillOpened,
} from "@/stores/tabs/settings-open-intent-store";
import {
  SIGNED_IN_USER,
  byBot,
  byPerson,
  deletedSkill,
  findListRow,
  findNotice,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  noticeIsShown,
  openNeedsApproval,
  SkillStoreShell,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type MountedSkillsPage,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

const ENVIRONMENT_ID = "env-a";
const CHANGED = "This changed while you were looking.";
const REFUSED = /^Couldn't read .+'s skills\.$/;
const LIST_KEY = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);

function skillWith(waiting: ListedSkill["waiting"]): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: "v1",
    inUse: {
      version: "v1",
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: 1_000,
    },
    waiting,
  });
}

const CHANGE = waitingChange({
  version: "w1",
  name: "notes",
  at: 1_000,
  by: byBot("Scribe"),
});

/** Draft's own waiting change, older than Notes', so its line is first on the strip. */
const DRAFT_CHANGE = waitingChange({
  version: "d1",
  name: "draft",
  at: 500,
  by: byBot("Scribe"),
});

function draftWith(waiting: ListedSkill["waiting"]): ListedSkill {
  return listedSkill({
    skillId: "draft",
    shared: "dv1",
    inUse: {
      version: "dv1",
      name: "draft",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: 500,
    },
    waiting,
  });
}

function shellWith(waiting: ListedSkill["waiting"]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skillWith(waiting)];
  shell.addVersion("v1", { "SKILL.md": "old line\n" }, {});
  shell.addVersion("w1", { "SKILL.md": "new line\n" }, { name: "notes" });
  return shell;
}

/** {@link shellWith}, with Draft and the change waiting on it beside Notes. */
function shellWithDraft(notes: ListedSkill["waiting"]): SkillStoreShell {
  const shell = shellWith(notes);
  shell.skills = [draftWith([DRAFT_CHANGE]), skillWith(notes)];
  shell.addVersion("dv1", { "SKILL.md": "old draft\n" }, {});
  shell.addVersion("d1", { "SKILL.md": "new draft\n" }, { name: "draft" });
  return shell;
}

/** The store's answer once the person has lost their seat in the team. */
const REFUSED_LIST: SkillsRequestResult = {
  kind: "answered",
  status: 403,
  text: JSON.stringify({ code: "environment_action_forbidden" }),
};

/**
 * Holds every read of `route` sent from here on until the case lets it answer.
 * Each answers what the store held when it was sent, so a read on its way keeps
 * the list, or the refusal, that it asked for.
 */
function holdReads(
  mounted: MountedSkillsPage,
  route: "list" | "deleted",
): Array<() => Promise<void>> {
  const { harness, shell } = mounted;
  const held: Array<() => Promise<void>> = [];
  vi.spyOn(harness.auth, "skillsRequest").mockImplementation((asked, body) => {
    if (asked !== route) return shell.request(asked, body);
    const sent: SkillsRequestResult = shell.failing.get(route) ?? {
      kind: "answered",
      status: 200,
      text: JSON.stringify(
        route === "list"
          ? { newSkillsMode: "self_evolving", skills: shell.skills }
          : { skills: shell.deleted },
      ),
    };
    const released = Promise.withResolvers<SkillsRequestResult>();
    held.push(async () => {
      await act(async () => {
        released.resolve(sent);
        // Every step from the answer to the page is a microtask, so all of
        // them have run by the next task.
        await new Promise<void>((resolve) => notifyManager.schedule(resolve));
      });
    });
    return released.promise;
  });
  return held;
}

function ask(skillId: string, opens: SkillOpened): void {
  act(() =>
    armSkillReviewOpenIntent({
      environmentId: ENVIRONMENT_ID,
      skillId,
      opens,
    }),
  );
}

function askNotesReview(): void {
  ask("notes", { kind: "review", version: "w1" });
}

/** Waits for a read to be sent after the first `before` of them. */
async function sentAfter(
  reads: readonly unknown[],
  before: number,
): Promise<void> {
  await waitFor(() => expect(reads.length).toBeGreaterThan(before));
}

/** Lets every held read answer, in the order they were sent. */
async function answerAll(
  reads: ReadonlyArray<() => Promise<void>>,
): Promise<void> {
  for (const answer of reads) await answer();
}

/** A notice is drawn after it is raised, so one raised here shows that no earlier one is still on its way. */
async function expectNoChangedNotice(): Promise<void> {
  act(() => {
    toast("Drawn after the rest.");
  });
  await findNotice("Drawn after the rest.");
  expect(noticeIsShown(CHANGED)).toBe(false);
}

async function openHistoryTab(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole("tab", { name: "History" }));
  expect(
    await screen.findByText("No changes in the last 30 days."),
  ).toBeTruthy();
}

/** The tab is behind the dialog that opened over it, so hidden from roles. */
function selectedBehindDialog(tab: RegExp): string | null {
  return screen
    .getByRole("tab", { name: tab, hidden: true })
    .getAttribute("aria-selected");
}

async function mountRead(shell: SkillStoreShell): Promise<MountedSkillsPage> {
  const mounted = mountSkillsPage(shell, "team", "admin");
  await screen.findByRole("searchbox", { name: "Search skills" });
  return mounted;
}

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
});

describe("what the bell or a chat's card asks the Skills page to open", () => {
  it("opens a review the page's list holds before any list answer arrives, on one list request", async () => {
    const user = userEvent.setup();
    const mounted = await mountRead(shellWith([CHANGE]));
    await openHistoryTab(user);
    const lists = holdReads(mounted, "list");

    askNotesReview();

    const review = await screen.findByRole("dialog", { name: "notes" });
    expect(selectedBehindDialog(/^Needs approval/)).toBe("true");
    expect(lists).toHaveLength(1);
    await lists[0]();
    expect(screen.getByRole("dialog", { name: "notes" })).toBe(review);
    expect(lists).toHaveLength(1);
  });

  it("joins the list read a page mounted for the ask has begun", async () => {
    const user = userEvent.setup();
    const mounted = await mountRead(shellWith([CHANGE]));
    // The app keeps a list it has read; the harness drops it with the page.
    mounted.harness.queryClient.setQueryDefaults(LIST_KEY, {
      gcTime: Number.POSITIVE_INFINITY,
    });
    await openHistoryTab(user);
    act(() => useSettingsEnvironmentPickStore.setState({ pick: null }));
    expect(screen.queryByRole("tab", { name: "History" })).toBeNull();
    const lists = holdReads(mounted, "list");

    act(() => {
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: ENVIRONMENT_ID },
      });
      askNotesReview();
    });

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(lists).toHaveLength(1);
  });

  it("opens once the page's own first read lands, with one list request in all", async () => {
    const shell = shellWith([CHANGE]);
    const release = shell.hold("list");
    mountSkillsPage(shell, "team", "admin");

    askNotesReview();
    await waitFor(() => {
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      expect(shell.callsTo("list")).toHaveLength(1);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    release();

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(shell.callsTo("list")).toHaveLength(1);
    await expectNoChangedNotice();
  });

  it.each([
    {
      gone: "a skill removed since",
      opens: { kind: "skill" } as const,
      after: [] as ListedSkill[],
    },
    {
      gone: "a change decided since",
      opens: { kind: "review", version: "w1" } as const,
      after: [skillWith([])],
    },
  ])(
    "opens $gone from the list the page holds, then says it changed",
    async ({ opens, after }) => {
      const shell = shellWith([CHANGE]);
      const mounted = await mountRead(shell);
      shell.skills = after;
      const lists = holdReads(mounted, "list");

      ask("notes", opens);

      expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
      await lists[0]();
      expect(await screen.findByText(CHANGED)).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );

  it("waits for a read begun after the ask for a change the held list lacks, then opens it", async () => {
    const shell = shellWith([]);
    const mounted = await mountRead(shell);
    const lists = holdReads(mounted, "list");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await sentAfter(lists, 0);
    shell.skills = [skillWith([CHANGE])];

    askNotesReview();
    await sentAfter(lists, 1);
    // The read from before the ask answers without the change.
    await lists[0]();

    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
    await lists[1]();
    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    await expectNoChangedNotice();
  });

  it("opens nothing when that read fails, also once a later one succeeds", async () => {
    const shell = shellWith([]);
    const mounted = await mountRead(shell);
    shell.skills = [skillWith([CHANGE])];
    const lists = holdReads(mounted, "list");
    shell.failing.set("list", { kind: "no_response" });

    askNotesReview();
    await sentAfter(lists, 0);
    await answerAll(lists);

    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
    shell.failing.delete("list");
    const failed = lists.length;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await sentAfter(lists, failed);
    await answerAll(lists.slice(failed));
    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
  });

  it("opens nothing when the list is refused, neither from a read sent before the press nor once it is admitted again", async () => {
    const shell = shellWith([]);
    const mounted = await mountRead(shell);
    const lists = holdReads(mounted, "list");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await sentAfter(lists, 0);
    shell.failing.set("list", REFUSED_LIST);

    askNotesReview();
    await sentAfter(lists, 1);
    await lists[1]();
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    await lists[0]();

    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Needs approval" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
    shell.failing.delete("list");
    shell.skills = [skillWith([CHANGE])];
    const refused = lists.length;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await sentAfter(lists, refused);
    await answerAll(lists.slice(refused));
    expect(screen.getByRole("table", { name: "Needs approval" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
  });

  it("opens the change asked for when another decision lands while the page reads for it, and keeps that decision", async () => {
    const user = userEvent.setup();
    const shell = shellWithDraft([]);
    const mounted = await mountRead(shell);
    const strip = await openNeedsApproval();
    const releaseWrite = shell.hold("write");
    await user.click(needsApprovalRowButton(strip, "draft", false));
    const review = await screen.findByRole("dialog", { name: "draft" });
    await within(review).findByText("Proposed");
    await user.click(within(review).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    await user.click(within(review).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    shell.skills = [draftWith([DRAFT_CHANGE]), skillWith([CHANGE])];
    const lists = holdReads(mounted, "list");

    askNotesReview();
    await sentAfter(lists, 0);
    // The decision lands first: the store has it for every read sent after.
    shell.skills = [draftWith([]), skillWith([CHANGE])];
    const beforeDecision = lists.length;
    act(() => releaseWrite());
    await sentAfter(lists, beforeDecision);
    await expectNoChangedNotice();
    await answerAll(lists);

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(needsApprovalRowButtons(strip, true)).toHaveLength(1);
    await expectNoChangedNotice();
  });

  it("keeps the newer press when the one before it is still being read for", async () => {
    const shell = shellWithDraft([]);
    const mounted = await mountRead(shell);
    shell.skills = [draftWith([DRAFT_CHANGE]), skillWith([CHANGE])];
    const lists = holdReads(mounted, "list");
    askNotesReview();
    await sentAfter(lists, 0);

    ask("draft", { kind: "review", version: "d1" });
    const newer = await screen.findByRole("dialog", { name: "draft" });
    await answerAll(lists);

    expect(screen.getByRole("dialog", { name: "draft" })).toBe(newer);
    expect(screen.queryByRole("dialog", { name: "notes" })).toBeNull();
    await expectNoChangedNotice();
  });

  it("keeps a skill opened by hand while the page reads for the ask", async () => {
    const user = userEvent.setup();
    const shell = shellWith([]);
    const other = listedSkill({ skillId: "other-skill" });
    shell.skills = [other];
    const mounted = await mountRead(shell);
    shell.skills = [skillWith([]), other];
    const lists = holdReads(mounted, "list");

    ask("notes", { kind: "skill" });
    await sentAfter(lists, 0);
    await user.click(await findListRow("other-skill"));
    const byHand = await screen.findByRole("dialog", { name: "other-skill" });
    await answerAll(lists);

    expect(screen.getByRole("dialog", { name: "other-skill" })).toBe(byHand);
    expect(screen.queryByRole("dialog", { name: "notes" })).toBeNull();
    await expectNoChangedNotice();
  });

  it("keeps a review opened from a skill's dialog while the page reads for the ask", async () => {
    const user = userEvent.setup();
    const shell = shellWith([]);
    const other = listedSkill({
      skillId: "other-skill",
      waiting: [waitingChange({ version: "other-w1", name: "other-skill" })],
    });
    shell.skills = [skillWith([]), other];
    shell.addVersion(
      "other-skill-v1",
      { "SKILL.md": "B's current instructions.\n" },
      { name: "other-skill" },
    );
    shell.addVersion(
      "other-w1",
      { "SKILL.md": "B's waiting proposal.\n" },
      { name: "other-skill" },
    );
    const mounted = await mountRead(shell);
    await user.click(await findListRow("other-skill"));
    const detail = await screen.findByRole("dialog", { name: "other-skill" });
    await within(detail).findByText("B's current instructions.");
    shell.skills = [skillWith([CHANGE]), other];
    const lists = holdReads(mounted, "list");
    askNotesReview();
    await sentAfter(lists, 0);

    await user.click(within(detail).getByRole("button", { name: "Review" }));
    const review = await screen.findByRole("dialog", { name: "other-skill" });
    await within(review).findByText("Proposed");
    await answerAll(lists);

    expect(screen.getByRole("dialog", { name: "other-skill" })).toBe(review);
    expect(within(review).getByTestId("diff-patch").textContent).toContain(
      "B's waiting proposal.",
    );
    expect(screen.queryByRole("dialog", { name: "notes" })).toBeNull();
    await expectNoChangedNotice();
  });

  it("does not open the review after leaving Skills while the page reads for it", async () => {
    const user = userEvent.setup();
    const shell = shellWith([]);
    const mounted = await mountRead(shell);
    shell.skills = [skillWith([CHANGE])];
    const lists = holdReads(mounted, "list");

    askNotesReview();
    await sentAfter(lists, 0);
    await user.click(screen.getByRole("tab", { name: "History" }));
    await answerAll(lists);
    await user.click(screen.getByRole("tab", { name: /^Shared/ }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
  });

  it("drops the open when the person picks an environment while the page reads for it", async () => {
    const shell = shellWith([]);
    const mounted = await mountRead(shell);
    shell.skills = [skillWith([CHANGE])];
    const lists = holdReads(mounted, "list");
    askNotesReview();
    await sentAfter(lists, 0);

    // The one already shown, so the page stays.
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });
    await answerAll(lists);

    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
  });

  it("drops the open when another person is signed in while the page reads for it", async () => {
    const shell = shellWith([]);
    const mounted = await mountRead(shell);
    shell.skills = [skillWith([CHANGE])];
    const lists = holdReads(mounted, "list");
    askNotesReview();
    await sentAfter(lists, 0);
    const mine = lists.length;

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "user-b",
          userName: "B",
          email: "b@example.test",
        },
        contextMetadata: { userId: "user-b", username: "b" },
      });
    });
    await sentAfter(lists, mine);
    await answerAll(lists.slice(mine));
    await answerAll(lists.slice(0, mine));

    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
  });
});

describe("a skill opened from a chat's skill card onto the Skills page", () => {
  it("opens the skill itself, with no version asked, on one fresh read of a list that lacked it", async () => {
    const shell = shellWith([]);
    shell.skills = [draftWith([])];
    const mounted = await mountRead(shell);
    shell.skills = [draftWith([]), skillWith([])];
    const lists = holdReads(mounted, "list");

    ask("notes", { kind: "skill" });
    await sentAfter(lists, 0);
    expect(screen.queryByRole("dialog")).toBeNull();
    await answerAll(lists);

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(lists).toHaveLength(1);
    await expectNoChangedNotice();
  });

  it("opens the skill asked for over the box of one the same read takes away, and says nothing changed", async () => {
    const user = userEvent.setup();
    const shell = shellWith([]);
    shell.skills = [draftWith([])];
    await mountRead(shell);
    await user.click(await findListRow("draft"));
    await screen.findByRole("dialog", { name: "draft" });
    shell.skills = [skillWith([])];

    ask("notes", { kind: "skill" });

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "draft" })).toBeNull();
    await expectNoChangedNotice();
  });

  it("says it changed, and opens nothing, when the skill is not in the list", async () => {
    await mountRead(shellWith([]));

    ask("never-listed", { kind: "skill" });

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a skill's History opened from a chat's skill card onto the Skills page", () => {
  const REMOVED_BY_DANA = "Deleted by Dana · 3h. Agents no longer use it.";

  /**
   * `notes` was deleted by Dana (`notes-gone`) and can be restored; v1 is
   * what Restore brings back. Another skill keeps the list from being empty.
   */
  function shellWithNotesDeleted(
    skillsListed: readonly ListedSkill[],
    restore: string | null,
  ): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [draftWith([]), ...skillsListed];
    shell.deleted = [
      deletedSkill({
        skillId: "notes",
        deleted: {
          version: "notes-gone",
          by: byPerson("Dana"),
          at: minutesAgo(3 * 60),
        },
        restore,
      }),
    ];
    shell.histories.set("notes", [
      historyVersion({
        version: "v1",
        reason: "First draft",
        at: minutesAgo(5 * 60),
      }),
      historyVersion({
        version: "notes-gone",
        reason: "Removed",
        gone: true,
        at: minutesAgo(3 * 60),
      }),
    ]);
    shell.addVersion("v1", { "SKILL.md": "first line\n" }, { name: "notes" });
    shell.addVersion(
      "notes-gone",
      { "SKILL.md": "first line\n" },
      { name: "notes", gone: true },
    );
    return shell;
  }

  function askHistoryOf(skillId: string, version: string): void {
    ask(skillId, { kind: "history", version });
  }

  it.each([
    { asked: "v1", chosen: /First draft/ },
    { asked: "notes-gone", chosen: /Deleted/ },
  ])(
    "opens a deleted skill on its History, with the entry for $asked chosen",
    async ({ asked, chosen }) => {
      await mountRead(shellWithNotesDeleted([], "v1"));

      askHistoryOf("notes", asked);

      const dialog = await screen.findByRole("dialog", { name: "notes" });
      expect(within(dialog).getByText(REMOVED_BY_DANA)).toBeTruthy();
      expect(
        within(dialog)
          .getByRole("tab", { name: "History" })
          .getAttribute("aria-selected"),
      ).toBe("true");
      await waitFor(() =>
        expect(
          within(dialog)
            .getByRole("button", { name: chosen })
            .getAttribute("aria-pressed"),
        ).toBe("true"),
      );
      await expectNoChangedNotice();
    },
  );

  it("opens a deleted skill that the list still holds for a change waiting on its restore", async () => {
    const restoreWaits = listedSkill({
      skillId: "notes",
      shared: "notes-gone",
      inUse: null,
      waiting: [waitingChange({ version: "restore-w1", name: "notes" })],
    });
    await mountRead(shellWithNotesDeleted([restoreWaits], null));

    askHistoryOf("notes", "notes-gone");

    const dialog = await screen.findByRole("dialog", { name: "notes" });
    expect(within(dialog).getByText(REMOVED_BY_DANA)).toBeTruthy();
    await expectNoChangedNotice();
  });

  it("opens a skill removed since from the list the page holds, then shows it as removed", async () => {
    const shell = shellWithNotesDeleted([skillWith([])], "v1");
    const removed = shell.deleted;
    shell.deleted = [];
    const mounted = await mountRead(shell);
    shell.skills = [draftWith([])];
    shell.deleted = removed;
    const lists = holdReads(mounted, "list");

    askHistoryOf("notes", "v1");

    const dialog = await screen.findByRole("dialog", { name: "notes" });
    expect(within(dialog).queryByText(REMOVED_BY_DANA)).toBeNull();
    await lists[0]();
    expect(await screen.findByText(REMOVED_BY_DANA)).toBeTruthy();
    await expectNoChangedNotice();
  });

  it("opens a skill restored since the page read it as removed, though the deleted skills answer before the list", async () => {
    const user = userEvent.setup();
    const shell = shellWithNotesDeleted([], "v1");
    const mounted = await mountRead(shell);
    await user.click(screen.getByRole("tab", { name: "History" }));
    const history = await screen.findByRole("table", { name: "History" });
    expect(within(history).getByText("notes")).toBeTruthy();
    shell.skills = [draftWith([]), skillWith([])];
    shell.deleted = [];
    const lists = holdReads(mounted, "list");

    askHistoryOf("notes", "v1");
    await sentAfter(lists, 0);
    // The deleted skills have answered with nothing by now; the list has not.
    await expectNoChangedNotice();
    expect(screen.queryByRole("dialog")).toBeNull();
    await answerAll(lists);

    const dialog = await screen.findByRole("dialog", { name: "notes" });
    expect(within(dialog).queryByText(REMOVED_BY_DANA)).toBeNull();
    await expectNoChangedNotice();
  });

  it("waits for the deleted skills before saying it changed, then opens the skill it holds", async () => {
    const shell = shellWithNotesDeleted([], "v1");
    const releaseDeleted = shell.hold("deleted");
    const mounted = mountSkillsPage(shell, "team", "admin");
    const lists = holdReads(mounted, "list");

    askHistoryOf("notes", "notes-gone");
    // The list has no such skill; the deleted ones may.
    await sentAfter(lists, 0);
    await answerAll(lists);

    expect(screen.queryByRole("dialog")).toBeNull();
    await expectNoChangedNotice();
    releaseDeleted();
    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    await expectNoChangedNotice();
  });

  it("says it changed, and opens nothing, once the deleted skills are read and hold no such skill either", async () => {
    const shell = shellWithNotesDeleted([], "v1");
    shell.deleted = [];
    await mountRead(shell);

    askHistoryOf("notes", "notes-gone");

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reads the deleted skills again for the ask, not joining a read from before the removal", async () => {
    const shell = shellWithNotesDeleted([], "v1");
    const removed = shell.deleted;
    shell.deleted = [];
    const mounted = await mountRead(shell);
    const deleted = holdReads(mounted, "deleted");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await sentAfter(deleted, 0);
    shell.deleted = removed;

    askHistoryOf("notes", "notes-gone");
    await sentAfter(deleted, 1);
    await answerAll(deleted);

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    await expectNoChangedNotice();
  });

  it("opens the dialog of a skill that is already open afresh, on the version a second card asks of it", async () => {
    const user = userEvent.setup();
    const shell = shellWith([]);
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    shell.addVersion("v2", { "SKILL.md": "second line\n" }, { name: "notes" });
    await mountRead(shell);
    const chosenEntry = (name: RegExp): string | null =>
      within(screen.getByRole("dialog", { name: "notes" }))
        .getByRole("button", { name })
        .getAttribute("aria-pressed");
    askHistoryOf("notes", "v1");
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    await user.click(
      await within(dialog).findByRole("button", { name: /Second draft/ }),
    );
    expect(chosenEntry(/Second draft/)).toBe("true");

    askHistoryOf("notes", "v1");

    await waitFor(() => expect(chosenEntry(/First draft/)).toBe("true"));
    expect(chosenEntry(/Second draft/)).toBe("false");
    await expectNoChangedNotice();
  });
});
