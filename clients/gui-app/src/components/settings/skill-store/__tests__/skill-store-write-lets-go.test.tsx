import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { notifyManager } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { skillListQueryOptions } from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SIGNED_IN_USER,
  WHOLE_ENVIRONMENT,
  answered,
  appliesToButton,
  botRow,
  chooseSkillMode,
  environmentRow,
  findListRow,
  findNotice,
  modeLabelOf,
  modeSelectOf,
  mountSkillsPage,
  unmountSkillsPage,
  whenQueryState,
  type ListedSkill,
  type Place,
  type SkillMode,
  type SkillStoreShell,
  PICKER_NAME,
  whoChoice,
} from "./skill-store-test-support";
import {
  CHANGE,
  TEN_MINUTES_AGO,
  notes,
  openSkill,
  shellWith,
} from "./skill-store-actions-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

const RELEASE_BOT: Place = {
  kind: "bot",
  taskId: "task-release",
  chatId: "chat-release",
  name: "Release bot",
};

/**
 * Resolves once the list is being read again after a write. A write that ends
 * with its answer has ended by then, and one that waits for this read has not,
 * so the same moment tells the two apart.
 */
async function rereadAsked(
  harness: TeamPageHarness,
  pageEnvironmentId: string,
): Promise<void> {
  const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, pageEnvironmentId);
  await act(async () => {
    await whenQueryState(
      harness,
      listKey,
      () =>
        harness.queryClient.getQueryState(listKey)?.fetchStatus === "fetching",
    );
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
}

function isModeOff(dialog: HTMLElement): boolean {
  return modeSelectOf(dialog).getAttribute("aria-disabled") === "true";
}

/** "Who gets it" is off by `aria-disabled` alone: natively disabled, it could not take the keyboard back. */
function isAppliesToOff(dialog: HTMLElement, reach: string): boolean {
  const button = appliesToButton(dialog, reach);
  expect(button.hasAttribute("disabled")).toBe(false);
  return button.getAttribute("aria-disabled") === "true";
}

function notesAt(places: readonly Place[], version: string): ListedSkill {
  return notes({
    shared: version,
    inUse: {
      version,
      name: "notes",
      description: null,
      places,
      changedAt: TEN_MINUTES_AGO,
    },
  });
}

function shellAppliedTo(places: readonly Place[]): SkillStoreShell {
  const shell = shellWith(notesAt(places, "v1"));
  shell.places = [
    environmentRow(ACME_PLACE),
    botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
  ];
  for (const version of ["v2", "v3"])
    shell.addVersion(version, { "SKILL.md": "old line\n" }, {});
  return shell;
}

/** A wide choice of who gets a skill, or a task or bot to tick under the third. */
type Pick = "environment" | "all_users" | { readonly box: string };

/** Opens "Who gets it" where it says `reach`, picks `pick` and applies, answering the question a narrowing asks. */
async function applyTo(
  user: UserEvent,
  dialog: HTMLElement,
  change: {
    readonly reach: string;
    readonly pick: Pick;
    readonly narrows: boolean;
  },
): Promise<void> {
  await user.click(appliesToButton(dialog, change.reach));
  const panel = await screen.findByRole("dialog", { name: PICKER_NAME });
  if (typeof change.pick === "string") {
    await user.click(whoChoice(panel, change.pick));
  } else {
    await user.click(whoChoice(panel, "only"));
    await user.click(
      await within(panel).findByRole("checkbox", { name: change.pick.box }),
    );
  }
  await user.click(within(panel).getByRole("button", { name: "Apply" }));
  if (change.narrows)
    await user.click(await screen.findByRole("button", { name: "Narrow" }));
}

describe("a mode change whose answer says what it left", () => {
  it("shows the new mode and can be pressed again while the list is still being read", async () => {
    const shell = shellWith(notes({ mode: "self_evolving" }));
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const dialog = await openSkill(userEvent.setup());
    shell.hold("list");

    chooseSkillMode(dialog, "supervised");
    await findNotice("Set to Supervised.");
    await rereadAsked(harness, ENVIRONMENT_ID);

    expect(modeLabelOf(dialog)).toBe("Supervised");
    expect(isModeOff(dialog)).toBe(false);
    chooseSkillMode(dialog, "frozen");
    await findNotice("Set to Frozen.");
    await rereadAsked(harness, ENVIRONMENT_ID);
    expect(modeLabelOf(dialog)).toBe("Frozen");
    expect(shell.writes()).toHaveLength(2);
  });

  it("shows what the server says once the list is read, where that is something else", async () => {
    const shell = shellWith(notes({ mode: "self_evolving" }));
    mountSkillsPage(shell, "team", "admin");
    const dialog = await openSkill(userEvent.setup());
    const answerTheList = shell.hold("list");
    chooseSkillMode(dialog, "supervised");
    await findNotice("Set to Supervised.");
    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Supervised"));

    // Another admin froze it before the list was read.
    shell.skills = [notes({ mode: "frozen" })];
    answerTheList();

    await waitFor(() => expect(modeLabelOf(dialog)).toBe("Frozen"));
  });

  it.each<{
    readonly because: string;
    readonly skill: ListedSkill;
    readonly chosen: SkillMode;
    readonly held: readonly string[];
    readonly released: readonly string[];
    readonly notice: string;
  }>([
    {
      because: "it held a change",
      skill: notes({ mode: "self_evolving" }),
      chosen: "supervised",
      held: ["w1"],
      released: [],
      notice: "Set to Supervised. A change that was in use now waits.",
    },
    {
      because: "it released a change",
      skill: notes({ mode: "supervised" }),
      chosen: "self_evolving",
      held: [],
      released: ["w1"],
      notice: "Set to Self-evolving. The waiting change is now in use.",
    },
    {
      because: "a change waits",
      skill: notes({ mode: "supervised", waiting: [CHANGE] }),
      chosen: "frozen",
      held: [],
      released: [],
      notice: "Set to Frozen.",
    },
    {
      because: "it is from a repository",
      skill: notes({
        mode: "supervised",
        source: { kind: "repo", label: "acme/skills" },
      }),
      chosen: "frozen",
      held: [],
      released: [],
      notice: "Set to Frozen.",
    },
  ])(
    "keeps the setting off until the list is read where $because",
    async ({ skill, chosen, held, released, notice }) => {
      const shell = shellWith(skill);
      shell.onWrite = () => {
        shell.skills = [{ ...skill, mode: chosen }];
        return answered({
          outcome: "mode_set",
          skillId: "notes",
          mode: chosen,
          held,
          released,
        });
      };
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const dialog = await openSkill(userEvent.setup());
      const answerTheList = shell.hold("list");

      chooseSkillMode(dialog, chosen);
      await findNotice(notice);
      await rereadAsked(harness, ENVIRONMENT_ID);

      expect(isModeOff(dialog)).toBe(true);
      answerTheList();
      await waitFor(() => expect(isModeOff(dialog)).toBe(false));
    },
  );
});

describe("a change of who gets a skill whose answer says what it left", () => {
  it("says the new places at once, and sends the next change on the version the answer made", async () => {
    const shell = shellAppliedTo([WHOLE_ENVIRONMENT]);
    shell.onWrite = () =>
      answered({
        outcome: "live",
        skillId: "notes",
        version: `v${String(shell.writes().length + 1)}`,
      });
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);
    shell.hold("list");

    await applyTo(user, dialog, {
      reach: "All of Acme",
      pick: { box: "Release bot" },
      narrows: true,
    });
    await findNotice("Applied");
    await rereadAsked(harness, ENVIRONMENT_ID);

    expect(isAppliesToOff(dialog, "Only Release bot")).toBe(false);
    await applyTo(user, dialog, {
      reach: "Only Release bot",
      pick: "environment",
      narrows: false,
    });
    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    expect(shell.writes().map((write) => write.base)).toEqual(["v1", "v2"]);
  });

  it("changes the list of the environment it was made in alone, and has another's read again", async () => {
    const shell = shellAppliedTo([WHOLE_ENVIRONMENT]);
    // The same skill in Personal, on a version and a place of its own.
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      notesAt(
        [{ kind: "factory", taskId: "task-journal", name: "Journal" }],
        "v3",
      ),
    ]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    shell.environmentId = null;
    const personalKey = skillStoreQueryKeys.list(
      SIGNED_IN_USER,
      PERSONAL_ENVIRONMENT_ID,
    );
    // Held with nothing on the page showing it.
    harness.queryClient.setQueryDefaults(personalKey, {
      gcTime: Number.POSITIVE_INFINITY,
    });
    const held = await harness.queryClient.fetchQuery(
      skillListQueryOptions(
        harness.auth,
        SIGNED_IN_USER,
        PERSONAL_ENVIRONMENT_ID,
      ),
    );
    const user = userEvent.setup();
    const dialog = await openSkill(user);
    shell.hold("list");

    await applyTo(user, dialog, {
      reach: "All of Acme",
      pick: { box: "Release bot" },
      narrows: true,
    });
    await findNotice("Applied");
    await rereadAsked(harness, ENVIRONMENT_ID);

    expect(isAppliesToOff(dialog, "Only Release bot")).toBe(false);
    expect(harness.queryClient.getQueryData(personalKey)).toEqual(held);
    expect(harness.queryClient.getQueryState(personalKey)?.isInvalidated).toBe(
      true,
    );
  });

  it.each<{
    readonly where: string;
    readonly before: Place;
    readonly reach: string;
    readonly pick: Pick;
    readonly narrows: boolean;
    readonly reachAfter: string;
  }>([
    {
      where: "it goes to everyone",
      before: WHOLE_ENVIRONMENT,
      reach: "All of Acme",
      pick: "all_users",
      narrows: false,
      reachAfter: "Acme and everyone's Personal",
    },
    {
      where: "it was on everyone",
      before: { kind: "all_users" },
      reach: "Acme and everyone's Personal",
      pick: "environment",
      narrows: true,
      reachAfter: "All of Acme",
    },
  ])("says the new places at once where $where", async (change) => {
    const shell = shellAppliedTo([change.before]);
    shell.onWrite = () =>
      answered({ outcome: "live", skillId: "notes", version: "v2" });
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openSkill(user);
    shell.hold("list");

    await applyTo(user, dialog, change);
    await findNotice("Applied");
    await rereadAsked(harness, ENVIRONMENT_ID);

    expect(isAppliesToOff(dialog, change.reachAfter)).toBe(false);
  });

  it("keeps Who gets it off until Personal's list is read, for a team's skill changed from the Personal page", async () => {
    const teamNotes = (places: readonly Place[], version: string) => ({
      ...notesAt(places, version),
      owner: {
        kind: "team" as const,
        name: "Acme",
        environmentId: ENVIRONMENT_ID,
      },
    });
    const shell = shellAppliedTo([WHOLE_ENVIRONMENT]);
    shell.skills = [teamNotes([WHOLE_ENVIRONMENT], "v1")];
    shell.onWrite = () => {
      shell.skills = [teamNotes([RELEASE_BOT], "v2")];
      return answered({ outcome: "live", skillId: "notes", version: "v2" });
    };
    const { harness } = mountSkillsPage(shell, "personal", "owner");
    // The change is written to the team's environment, not the page's.
    shell.environmentId = null;
    const user = userEvent.setup();
    await user.click(await findListRow("notes"));
    const dialog = await screen.findByRole("dialog", { name: "notes" });
    const answerTheList = shell.hold("list");

    await applyTo(user, dialog, {
      reach: "All of Acme",
      pick: { box: "Release bot" },
      narrows: true,
    });
    await findNotice("Applied");
    await rereadAsked(harness, PERSONAL_ENVIRONMENT_ID);

    expect(isAppliesToOff(dialog, "All of Acme")).toBe(true);
    answerTheList();
    await waitFor(() =>
      expect(isAppliesToOff(dialog, "Only Release bot")).toBe(false),
    );
  });

  it.each<{
    readonly where: string;
    readonly before: Place;
    readonly reach: string;
    readonly pick: Pick;
    readonly narrows: boolean;
    readonly answer: object;
    readonly notice: string;
    readonly after: Place;
    readonly reachAfter: string;
  }>([
    {
      where: "no version is named",
      before: RELEASE_BOT,
      reach: "Only Release bot",
      pick: "environment",
      narrows: false,
      answer: { outcome: "live" },
      notice: "Applied",
      after: WHOLE_ENVIRONMENT,
      reachAfter: "All of Acme",
    },
    {
      where: "it was only sent in",
      before: RELEASE_BOT,
      reach: "Only Release bot",
      pick: "environment",
      narrows: false,
      answer: { outcome: "waiting" },
      notice: "Sent for approval",
      after: RELEASE_BOT,
      reachAfter: "Only Release bot",
    },
  ])(
    "keeps Who gets it off until the list is read where $where",
    async (change) => {
      const shell = shellAppliedTo([change.before]);
      shell.onWrite = () => {
        shell.skills = [notesAt([change.after], "v2")];
        return answered({ ...change.answer, skillId: "notes" });
      };
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const dialog = await openSkill(user);
      const answerTheList = shell.hold("list");

      await applyTo(user, dialog, change);
      await findNotice(change.notice);
      await rereadAsked(harness, ENVIRONMENT_ID);

      expect(isAppliesToOff(dialog, change.reach)).toBe(true);
      answerTheList();
      await waitFor(() =>
        expect(isAppliesToOff(dialog, change.reachAfter)).toBe(false),
      );
    },
  );
});
