import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  SkillStoreShell,
  chooseMode,
  minutesAgo,
  mountSkillsPage,
  said,
  unmountSkillsPage,
  whoChoice,
} from "./skill-store-test-support";
import {
  applyButton,
  changeOn,
  decide,
  newSkill,
  newSkillReviewShowing,
  newSkillWaiting,
  onceAccepted,
  openPicker,
  openReviewAt,
  refocus,
  reviewShowing,
  shellOf,
  stepButton,
  whoGetsIt,
} from "./skill-review-steps-test-support";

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

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

const AS_IT_STARTS = { who: "All of Acme", mode: "Self-evolving" };
const AS_SET = { who: "Acme and everyone's Personal", mode: "Supervised" };
const SENT_AS_SET = {
  skillId: "new-a",
  result: {
    gone: false,
    places: [{ kind: "all_users" }],
  },
  mode: "supervised",
};

/** Files the store takes from a person: with other places, a version is saved anew. */
function filesOf(name: string): Readonly<Record<string, string>> {
  return {
    "SKILL.md": `---\nname: ${name}\ndescription: Notes.\n---\nRead it.\n`,
  };
}

/** New skills that wait, the first the newest, where new ones start Self-evolving. */
function startingSelfEvolving(...skillIds: string[]): SkillStoreShell {
  const shell = shellOf(
    ...skillIds.map((skillId, index) =>
      newSkillWaiting(skillId, 30 * (index + 1)),
    ),
  );
  for (const skillId of skillIds)
    shell.addVersion(`${skillId}-w`, filesOf(skillId), { name: skillId });
  shell.newSkillsMode = "self_evolving";
  return shell;
}

/** Somebody proposes `skillId` anew, in place of the `replaced` that waited. */
function proposeAnew(
  shell: SkillStoreShell,
  skillId: string,
  replaced: string,
  version: string,
): void {
  shell.addVersion(version, filesOf(skillId), { name: skillId });
  shell.skills = shell.skills.map((skill) =>
    skill.skillId === skillId
      ? {
          ...skill,
          waiting: [
            changeOn(skillId, version, minutesAgo(1)),
            ...skill.waiting.filter((change) => change.version !== replaced),
          ],
        }
      : skill,
  );
  refocus();
}

/** The change beside the one on screen is read before a step to it, so its read says it has come. */
async function readAhead(
  shell: SkillStoreShell,
  version: string,
): Promise<void> {
  await waitFor(() => {
    expect(shell.callsTo("version").map(({ body }) => body.version)).toContain(
      version,
    );
  });
}

/** Sets who gets the new skill on screen to everyone, and its mode to Supervised. */
async function setBoth(user: UserEvent, review: HTMLElement): Promise<void> {
  const panel = await openPicker(user, review);
  await user.click(whoChoice(panel, "all_users"));
  await user.click(applyButton(panel));
  await chooseMode(user, review, "Mode", "Supervised");
}

/** Who gets the new skill on screen, and its mode, as the review says them. */
async function setFor(
  review: HTMLElement,
): Promise<{ readonly who: string; readonly mode: string }> {
  return { who: said(await whoGetsIt(review)), mode: onceAccepted(review) };
}

describe("keeps what is set for a new skill", () => {
  it("while the arrows step away from it and back, and Approve sends it", async () => {
    const shell = startingSelfEvolving("new-a", "new-b");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await newSkillReviewShowing("new-a");
    expect(await setFor(review)).toEqual(AS_IT_STARTS);
    await setBoth(user, review);
    expect(await setFor(review)).toEqual(AS_SET);

    await user.click(stepButton(review, "Next change"));
    review = await newSkillReviewShowing("new-b");
    expect(await setFor(review)).toEqual(AS_IT_STARTS);
    await user.click(stepButton(review, "Previous change"));

    review = await newSkillReviewShowing("new-a");
    expect(await setFor(review)).toEqual(AS_SET);
    await decide(user, review, "Approve");
    await waitFor(() => {
      expect(shell.writes()).toHaveLength(1);
    });
    expect(shell.writes()[0]).toMatchObject(SENT_AS_SET);
  });

  it("after a decision on another moved the review on", async () => {
    const shell = startingSelfEvolving("new-a", "new-b", "new-c");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await newSkillReviewShowing("new-a");
    await setBoth(user, review);
    await user.click(stepButton(review, "Next change"));
    review = await newSkillReviewShowing("new-b");

    await decide(user, review, "Approve");
    review = await newSkillReviewShowing("new-c");
    expect(await setFor(review)).toEqual(AS_IT_STARTS);
    await user.click(stepButton(review, "Previous change"));

    review = await newSkillReviewShowing("new-a");
    expect(await setFor(review)).toEqual(AS_SET);
  });

  it("no longer than the proposal it was set for: one that replaced it starts as it asks, beside another that keeps its own", async () => {
    const shell = startingSelfEvolving("new-a", "new-b");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await newSkillReviewShowing("new-a");
    await setBoth(user, review);
    await user.click(stepButton(review, "Next change"));
    review = await newSkillReviewShowing("new-b");
    await chooseMode(user, review, "Mode", "Supervised");

    proposeAnew(shell, "new-a", "new-a-w", "new-a-later");
    await readAhead(shell, "new-a-later");
    await user.click(stepButton(review, "Previous change"));

    review = await reviewShowing("new-a", "Why: new-a-later");
    expect(await setFor(review)).toEqual(AS_IT_STARTS);
    await decide(user, review, "Approve");
    review = await newSkillReviewShowing("new-b");
    expect(await setFor(review)).toEqual({
      ...AS_IT_STARTS,
      mode: "Supervised",
    });
    await waitFor(() => {
      expect(shell.writes()).toHaveLength(1);
    });
    expect(shell.writes()[0]).toMatchObject({
      result: { version: "new-a-later" },
      mode: "self_evolving",
    });
  });

  it("as one mode for two that compete, as long as one it was set over still waits", async () => {
    const shell = startingSelfEvolving("new-a", "new-b");
    const [, beside] = shell.skills;
    shell.skills = [
      newSkill("new-a", [
        changeOn("new-a", "one", minutesAgo(30)),
        changeOn("new-a", "two", minutesAgo(20)),
      ]),
      beside,
    ];
    for (const version of ["one", "two"])
      shell.addVersion(version, filesOf("new-a"), { name: "new-a" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await reviewShowing("new-a", "Why: two");
    await setBoth(user, review);
    await user.click(stepButton(review, "Next change"));
    review = await newSkillReviewShowing("new-b");
    await user.click(stepButton(review, "Previous change"));

    review = await reviewShowing("new-a", "Why: two");
    expect(await setFor(review)).toEqual(AS_SET);
    await user.click(within(review).getAllByRole("tab")[1]);
    await reviewShowing("new-a", "Why: one");
    expect(await setFor(review)).toEqual({
      who: AS_IT_STARTS.who,
      mode: AS_SET.mode,
    });

    proposeAnew(shell, "new-a", "one", "three");
    await reviewShowing("new-a", "Why: three");
    expect(await setFor(review)).toEqual({
      who: AS_IT_STARTS.who,
      mode: AS_SET.mode,
    });

    await user.click(stepButton(review, "Next change"));
    review = await newSkillReviewShowing("new-b");
    proposeAnew(shell, "new-a", "two", "four");
    await readAhead(shell, "four");
    await user.click(stepButton(review, "Previous change"));
    review = await reviewShowing("new-a", "Why: four");
    expect(await setFor(review)).toEqual(AS_IT_STARTS);
  });

  it("no longer than the review is open", async () => {
    mountSkillsPage(startingSelfEvolving("new-a", "new-b"), "team", "admin");
    const user = userEvent.setup();
    await openReviewAt(user, 0);
    let review = await newSkillReviewShowing("new-a");
    await setBoth(user, review);

    await user.click(within(review).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await openReviewAt(user, 0);

    review = await newSkillReviewShowing("new-a");
    expect(await setFor(review)).toEqual(AS_IT_STARTS);
  });
});
