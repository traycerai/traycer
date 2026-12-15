import { act, render, screen, waitFor, within } from "@testing-library/react";
import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";
import { Toaster } from "sonner";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import {
  mountTeamPage,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SkillListTab } from "@/components/settings/skill-store/skill-list-tab";
import type { SkillListAnswer } from "@/hooks/skill-store/use-skill-store-reads";
import { skillListSchema } from "@/lib/skill-store/skill-store-answers";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  acknowledgeSettingsOpenIntent,
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
  useSkillReviewAsked,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import {
  byBot,
  listedSkill,
  mountSkillsPage,
  signInAsPerson,
  SkillStoreShell,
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

const ENVIRONMENT_ID = "env-a";
const CHANGED = "This changed while you were looking.";
const REFUSED = /^Couldn't read .+'s skills\.$/;
const DISPLAYED_LIST = ["review-test", "displayed-list"];

interface PendingList {
  readonly generation: number;
  release(): void;
}

const pendingLists: PendingList[] = [];
let listGeneration = 0;
let listCalls = 0;
let holdLists = false;
let refusing = false;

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
      usedInstead: null,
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
      usedInstead: null,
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

function answeredList(skills: readonly ListedSkill[]): SkillsRequestResult {
  return {
    kind: "answered",
    status: 200,
    text: JSON.stringify({ skills }),
  };
}

/** The store's answer once the person has lost their seat in the team. */
const REFUSED_LIST: SkillsRequestResult = {
  kind: "answered",
  status: 403,
  text: JSON.stringify({ code: "environment_action_forbidden" }),
};

/**
 * List answers are fixed when the call starts. A read already in flight keeps
 * the list or refusal it asked for, and one that starts afterwards sees the
 * store as it is now.
 */
function holdSnapshots(harness: TeamPageHarness, shell: SkillStoreShell): void {
  const skillsRequest = vi.spyOn(harness.auth, "skillsRequest");
  skillsRequest.mockImplementation(async (route, body) => {
    if (route !== "list") return shell.request(route, body);
    const skills = shell.skills.map((skill) => ({
      ...skill,
      waiting: [...skill.waiting],
    }));
    const answer = refusing ? REFUSED_LIST : answeredList(skills);
    const generation = listGeneration;
    listCalls += 1;
    if (!holdLists) return answer;
    return new Promise((resolve) => {
      pendingLists.push({ generation, release: () => resolve(answer) });
    });
  });
}

async function releaseGeneration(generation: number): Promise<void> {
  const ready = pendingLists.filter((call) => call.generation === generation);
  await act(async () => {
    for (const call of ready) {
      pendingLists.splice(pendingLists.indexOf(call), 1);
      call.release();
    }
    await Promise.resolve();
  });
}

function armNotes(): void {
  armSkillReviewOpenIntent({
    environmentId: ENVIRONMENT_ID,
    skillId: "notes",
    version: "w1",
  });
}

/** Hold the page on its earlier answer while the real confirmation reads. */
function ReviewOverEarlierList() {
  const list = useQuery(
    queryOptions<SkillListAnswer>({
      queryKey: DISPLAYED_LIST,
      queryFn: skipToken,
    }),
  );
  const review = useSkillReviewAsked(ENVIRONMENT_ID);
  return (
    <SkillListTab
      environmentId={ENVIRONMENT_ID}
      list={list}
      listKey={DISPLAYED_LIST}
      review={review}
      onReviewAnswered={acknowledgeSettingsOpenIntent}
      filter="all"
      search=""
      onFilter={() => undefined}
      onSearch={() => undefined}
      onOpenBuiltIn={() => undefined}
    />
  );
}

async function openDeleted(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole("tab", { name: "Deleted" }));
  expect(await screen.findByText("Nothing deleted.")).toBeTruthy();
}

afterEach(() => {
  holdLists = false;
  refusing = false;
  for (const call of pendingLists.splice(0)) call.release();
  listGeneration = 0;
  listCalls = 0;
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
});

/**
 * Draft is decided and its review closed while that decision is on its way;
 * then the bell opens Notes, whose change the store no longer offers this
 * person (`notes`). The confirmation reads before the store has the Draft
 * decision, and the decision lands while it is out.
 */
async function decideDraftWhileNotesIsConfirmed(
  notes: "gone" | "refused",
): Promise<void> {
  const user = userEvent.setup();
  const shell = shellWith([CHANGE]);
  shell.skills = [draftWith([DRAFT_CHANGE]), skillWith([CHANGE])];
  shell.addVersion("dv1", { "SKILL.md": "old draft\n" }, {});
  shell.addVersion("d1", { "SKILL.md": "new draft\n" }, { name: "draft" });
  const mounted = mountSkillsPage(shell, "team", "admin");
  const strip = await screen.findByRole("region", { name: "Needs approval" });
  const releaseWrite = shell.hold("write");
  await user.click(within(strip).getAllByRole("button", { name: "Review" })[0]);
  const review = await screen.findByRole("dialog", { name: "draft" });
  await within(review).findByText("Proposed");
  await user.click(within(review).getByRole("button", { name: "Accept" }));
  await waitFor(() => expect(shell.writes()).toHaveLength(1));
  await user.click(within(review).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  shell.skills = [draftWith([DRAFT_CHANGE]), skillWith([])];
  refusing = notes === "refused";
  holdSnapshots(mounted.harness, shell);
  holdLists = true;
  act(() => armNotes());
  await waitFor(() => expect(listCalls).toBe(1));
  shell.skills = [draftWith([]), skillWith([])];
  listGeneration = 1;
  releaseWrite();
  await waitFor(() =>
    expect(
      within(strip).getAllByRole("button", { name: "Review" }),
    ).toHaveLength(1),
  );
  await releaseGeneration(0);
}

describe("a review opened from the bell onto the Skills page", () => {
  it("opens the review from Deleted when that version is still waiting", async () => {
    const user = userEvent.setup();
    mountSkillsPage(shellWith([CHANGE]), "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await openDeleted(user);

    act(() => armNotes());

    expect(
      screen
        .getByRole("tab", { name: /^Skills/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    const review = await screen.findByRole("dialog", { name: "notes" });
    expect(review).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("says the change went away when Deleted was open and the version is gone", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await openDeleted(user);
    shell.skills = [skillWith([])];

    act(() => armNotes());

    expect(
      screen
        .getByRole("tab", { name: /^Skills/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens nothing when the confirmation read fails", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await openDeleted(user);
    shell.failing.set("list", { kind: "no_response" });
    const before = shell.callsTo("list").length;

    act(() => armNotes());
    await waitFor(() =>
      expect(shell.callsTo("list").length).toBeGreaterThan(before),
    );
    await waitFor(() =>
      expect(mounted.harness.queryClient.isFetching()).toBe(0),
    );

    expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("opens a change the confirmation finds when the page's list is from before it was proposed", async () => {
    const shell = shellWith([]);
    mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    shell.skills = [skillWith([CHANGE])];

    act(() => armNotes());

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("closes the confirmed review after two equal list reads in the same millisecond", async () => {
    const older = skillListSchema.parse({ skills: [skillWith([])] });
    const shell = shellWith([CHANGE]);
    const harness = mountTeamPage(poolSource("admin"), {});
    signInAsPerson(harness, shell);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1);
    try {
      await harness.queryClient.fetchQuery({
        queryKey: DISPLAYED_LIST,
        queryFn: () => Promise.resolve(older),
      });
      render(
        <harness.Wrapper>
          <ReviewOverEarlierList />
          <Toaster />
        </harness.Wrapper>,
      );

      act(() => armNotes());
      expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
      shell.skills = [skillWith([])];
      await act(async () => {
        await harness.queryClient.fetchQuery({
          queryKey: DISPLAYED_LIST,
          queryFn: () =>
            Promise.resolve(skillListSchema.parse({ skills: shell.skills })),
        });
      });
      expect(harness.queryClient.getQueryState(DISPLAYED_LIST)).toMatchObject({
        dataUpdateCount: 2,
        dataUpdatedAt: 1,
      });
      expect(harness.queryClient.getQueryData(DISPLAYED_LIST)).toBe(older);
      expect(await screen.findByText(CHANGED)).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: "notes" })).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps a list that reached the page after the press over the confirmation", async () => {
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    act(() => armNotes());
    await waitFor(() => expect(listCalls).toBe(1));
    shell.skills = [skillWith([])];
    listGeneration = 1;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(listCalls).toBe(2));

    await releaseGeneration(1);
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
    await releaseGeneration(0);

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
  });

  it("clears the page's list when the confirmation is refused, and a read from before the press cannot bring it back", async () => {
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(listCalls).toBe(1));
    refusing = true;
    listGeneration = 1;

    act(() => armNotes());
    await waitFor(() => expect(listCalls).toBe(2));
    await releaseGeneration(1);

    expect(await screen.findByText(REFUSED)).toBeTruthy();
    // The read from before the press, which the refusal dropped, answers
    // last.
    await releaseGeneration(0);
    await waitFor(() =>
      expect(mounted.harness.queryClient.isFetching()).toBe(0),
    );

    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(
      screen.queryByRole("searchbox", { name: "Search skills" }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says a change went when its confirmation finds it gone while another decision lands, and keeps that decision", async () => {
    await decideDraftWhileNotesIsConfirmed("gone");

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
  });

  it("opens nothing when its confirmation is refused while another decision lands", async () => {
    await decideDraftWhileNotesIsConfirmed("refused");

    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens only the newer review when the bell is pressed again before the first is confirmed", async () => {
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    act(() => armNotes());
    await waitFor(() => expect(listCalls).toBe(1));
    listGeneration = 1;
    act(() => armNotes());
    await waitFor(() => expect(listCalls).toBe(2));

    await releaseGeneration(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    await releaseGeneration(1);

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("does not open a review from a list read that was already in flight", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await openDeleted(user);
    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(listCalls).toBe(1));
    shell.skills = [skillWith([])];
    listGeneration = 1;

    act(() => armNotes());
    await act(async () => {
      await Promise.resolve();
    });
    await releaseGeneration(0);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(listCalls).toBeGreaterThan(1);
    await releaseGeneration(1);
    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not open the review after leaving Skills while the confirmation is still out", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await openDeleted(user);
    const release = shell.hold("list");
    const before = shell.callsTo("list").length;

    act(() => armNotes());
    await waitFor(() =>
      expect(shell.callsTo("list").length).toBeGreaterThan(before),
    );
    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    release();
    await waitFor(() =>
      expect(mounted.harness.queryClient.isFetching()).toBe(0),
    );
    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    await waitFor(() =>
      expect(mounted.harness.queryClient.isFetching()).toBe(0),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "Search skills" }),
    ).toBeTruthy();
  });

  it("drops the open when another person is signed in before it is confirmed", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await openDeleted(user);
    await waitFor(() =>
      expect(mounted.harness.queryClient.isFetching()).toBe(0),
    );
    holdSnapshots(mounted.harness, shell);
    holdLists = true;

    act(() => armNotes());
    await waitFor(() => expect(pendingLists).toHaveLength(1));

    listGeneration = 1;
    shell.skills = [skillWith([])];
    holdLists = false;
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
    await waitFor(() => expect(listCalls).toBeGreaterThan(1));
    await releaseGeneration(0);
    await waitFor(() =>
      expect(mounted.harness.queryClient.isFetching()).toBe(0),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });
});
