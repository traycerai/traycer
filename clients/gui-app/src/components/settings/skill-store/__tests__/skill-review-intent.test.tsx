import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import {
  requireViewingHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import type { SkillListAnswer } from "@/hooks/skill-store/use-skill-store-reads";
import { skillListSchema } from "@/lib/skill-store/skill-store-answers";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  armSkillReviewOpenIntent,
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import {
  BY_TRAYCER,
  SIGNED_IN_USER,
  byBot,
  byPerson,
  deletedSkill,
  findListRow,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageWithHandlers,
  shippedSkillsHandlers,
  SkillStoreShell,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireViewingHostClient(),
}));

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
const reviewConfirmation = vi.hoisted(() => ({
  answer: null as SkillListAnswer | null,
  onConfirmation: null as
    | ((answer: Promise<SkillListAnswer | undefined>) => void)
    | null,
}));

vi.mock("@/hooks/skill-store/use-skill-store-reads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/skill-store/use-skill-store-reads")
    >();
  return {
    ...actual,
    // Keep the confirmation answer independent of the page's displayed list.
    useConfirmedSkillList: (environmentId: string) => {
      const confirm = actual.useConfirmedSkillList(environmentId);
      return (reviewId: number, stillAsked: () => boolean) => {
        const answer = reviewConfirmation.answer;
        const confirmation =
          answer === null
            ? confirm(reviewId, stillAsked)
            : Promise.resolve(stillAsked() ? answer : undefined);
        reviewConfirmation.onConfirmation?.(confirmation);
        return confirmation;
      };
    },
  };
});

interface PendingList {
  readonly generation: number;
  release(): void;
}

const pendingLists: PendingList[] = [];
let listGeneration = 0;
let holdLists = false;
let refusing = false;
const listRequestWaiters: Array<() => void> = [];

function waitForListRequest(): Promise<void> {
  return new Promise((resolve) => listRequestWaiters.push(resolve));
}

function signalListRequest(): void {
  listRequestWaiters.shift()?.();
}

function observeListRequests(
  harness: TeamPageHarness,
  shell: SkillStoreShell,
): void {
  const skillsRequest = vi.spyOn(harness.auth, "skillsRequest");
  skillsRequest.mockImplementation(async (route, body) => {
    if (route === "list") signalListRequest();
    return shell.request(route, body);
  });
}

function waitForQueryCache(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  ready: () => boolean,
): Promise<void> {
  if (ready()) return Promise.resolve();
  const serializedKey = JSON.stringify(queryKey);
  return new Promise((resolve) => {
    let unsubscribe = (): void => {};
    let done = false;
    const check = (): void => {
      if (done || !ready()) return;
      done = true;
      unsubscribe();
      resolve();
    };
    unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (JSON.stringify(event.query.queryKey) === serializedKey) check();
    });
    check();
  });
}

function queryReadProgress(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
): { dataUpdateCount: number; errorUpdateCount: number } {
  const state = queryClient.getQueryState(queryKey);
  return {
    dataUpdateCount: state?.dataUpdateCount ?? 0,
    errorUpdateCount: state?.errorUpdateCount ?? 0,
  };
}

function waitForQueryRead(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  previous: { dataUpdateCount: number; errorUpdateCount: number },
): Promise<void> {
  return waitForQueryCache(queryClient, queryKey, () => {
    const state = queryClient.getQueryState(queryKey);
    return (
      state?.fetchStatus === "idle" &&
      (state.dataUpdateCount > previous.dataUpdateCount ||
        state.errorUpdateCount > previous.errorUpdateCount)
    );
  });
}

function waitForConfirmationRead(
  queryClient: QueryClient,
  reviewId: number,
): Promise<void> {
  const queryKey = skillStoreQueryKeys.reviewConfirmation(
    SIGNED_IN_USER,
    ENVIRONMENT_ID,
    reviewId,
  );
  return waitForQueryRead(queryClient, queryKey, {
    dataUpdateCount: 0,
    errorUpdateCount: 0,
  });
}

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

function answeredList(skills: readonly ListedSkill[]): SkillsRequestResult {
  return {
    kind: "answered",
    status: 200,
    text: JSON.stringify({ newSkillsFrozen: false, skills }),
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
    signalListRequest();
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
    opens: { kind: "review", version: "w1" },
  });
}

async function openDeleted(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole("tab", { name: "Deleted" }));
  expect(await screen.findByText("Nothing removed.")).toBeTruthy();
}

afterEach(() => {
  reviewConfirmation.answer = null;
  reviewConfirmation.onConfirmation = null;
  holdLists = false;
  refusing = false;
  for (const call of pendingLists.splice(0)) call.release();
  for (const resolve of listRequestWaiters.splice(0)) resolve();
  listGeneration = 0;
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
  const reviewId = useSettingsOpenIntentStore.getState().lastId + 1;
  const confirmationRead = waitForConfirmationRead(
    mounted.harness.queryClient,
    reviewId,
  );
  const requestArrived = waitForListRequest();
  act(() => armNotes());
  await requestArrived;
  shell.skills = [draftWith([]), skillWith([])];
  listGeneration = 1;
  releaseWrite();
  await waitFor(() =>
    expect(
      within(strip).getAllByRole("button", { name: "Review" }),
    ).toHaveLength(1),
  );
  await releaseGeneration(0);
  await confirmationRead;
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
    const release = shell.hold("list");
    observeListRequests(mounted.harness, shell);
    const requestArrived = waitForListRequest();
    const confirmation = Promise.withResolvers<SkillListAnswer | undefined>();
    reviewConfirmation.onConfirmation = confirmation.resolve;

    act(() => armNotes());
    await requestArrived;
    await act(async () => {
      release();
      await confirmation.promise;
    });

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

  it("expires the confirmed review on an equal page-list write in the same millisecond", async () => {
    const shell = shellWith([]);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1);
    try {
      const mounted = mountSkillsPage(shell, "team", "admin");
      const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
      await screen.findByRole("searchbox", { name: "Search skills" });
      await waitForQueryCache(mounted.harness.queryClient, listKey, () => {
        const state = mounted.harness.queryClient.getQueryState(listKey);
        return state?.status === "success" && state.dataUpdateCount === 1;
      });
      const displayed =
        mounted.harness.queryClient.getQueryData<SkillListAnswer>(listKey);
      if (displayed === undefined || displayed === null)
        throw new Error("the Skills page did not load its displayed list");
      reviewConfirmation.answer = skillListSchema.parse({
        newSkillsFrozen: false,
        skills: [skillWith([CHANGE])],
      });

      act(() => armNotes());
      expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
      await act(async () => {
        await mounted.harness.queryClient.fetchQuery<SkillListAnswer>({
          queryKey: listKey,
          queryFn: () => Promise.resolve(displayed),
        });
      });
      expect(mounted.harness.queryClient.getQueryState(listKey)).toMatchObject({
        dataUpdateCount: 2,
        dataUpdatedAt: 1,
      });
      expect(mounted.harness.queryClient.getQueryData(listKey)).toBe(displayed);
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
    const firstRequest = waitForListRequest();
    const firstConfirmationId =
      useSettingsOpenIntentStore.getState().lastId + 1;
    const firstConfirmation = waitForConfirmationRead(
      mounted.harness.queryClient,
      firstConfirmationId,
    );
    act(() => armNotes());
    await firstRequest;
    shell.skills = [skillWith([])];
    listGeneration = 1;
    const secondRequest = waitForListRequest();
    window.dispatchEvent(new Event("focus"));
    await secondRequest;

    await releaseGeneration(1);
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
    await releaseGeneration(0);
    await firstConfirmation;

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull();
  });

  it("keeps an ordinary skill opened while the bell confirmation is still out", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    const otherSkill = listedSkill({
      skillId: "other-skill",
      shared: "other-v1",
      inUse: {
        version: "other-v1",
        name: "other-skill",
        description: "Another skill.",
        places: [{ kind: "environment" }],
        changedAt: 1_000,
      },
    });
    shell.skills = [skillWith([CHANGE]), otherSkill];
    shell.addVersion(
      "other-v1",
      { "SKILL.md": "Another skill's instructions.\n" },
      { name: "other-skill" },
    );
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    const requestArrived = waitForListRequest();
    const reviewId = useSettingsOpenIntentStore.getState().lastId + 1;
    const confirmationRead = waitForConfirmationRead(
      mounted.harness.queryClient,
      reviewId,
    );

    act(() => armNotes());
    await requestArrived;
    await user.click(await findListRow("other-skill"));
    const otherDialog = await screen.findByRole("dialog", {
      name: "other-skill",
    });

    await releaseGeneration(0);
    await confirmationRead;

    expect(screen.getByRole("dialog", { name: "other-skill" })).toBe(
      otherDialog,
    );
    expect(screen.queryByRole("dialog", { name: "notes" })).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("keeps a detail's review open when an earlier bell confirmation returns", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    const otherChange = waitingChange({
      version: "other-w1",
      name: "other-skill",
      by: byBot("Scribe"),
    });
    const otherSkill = listedSkill({
      skillId: "other-skill",
      shared: "other-v1",
      inUse: {
        version: "other-v1",
        name: "other-skill",
        description: "Another skill.",
        places: [{ kind: "environment" }],
        changedAt: 1_000,
      },
      waiting: [otherChange],
    });
    shell.skills = [skillWith([CHANGE]), otherSkill];
    shell.addVersion(
      "other-v1",
      { "SKILL.md": "B's current instructions.\n" },
      { name: "other-skill" },
    );
    shell.addVersion(
      "other-w1",
      { "SKILL.md": "B's waiting proposal.\n" },
      { name: "other-skill" },
    );
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await user.click(await findListRow("other-skill"));
    const detail = await screen.findByRole("dialog", {
      name: "other-skill",
    });
    expect(
      await within(detail).findByText("B's current instructions."),
    ).toBeTruthy();

    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    const requestArrived = waitForListRequest();
    const reviewId = useSettingsOpenIntentStore.getState().lastId + 1;
    const confirmationRead = waitForConfirmationRead(
      mounted.harness.queryClient,
      reviewId,
    );
    act(() => armNotes());
    await requestArrived;

    await user.click(within(detail).getByRole("button", { name: "Review" }));
    const review = await screen.findByRole("dialog", { name: "other-skill" });
    expect(await within(review).findByText("Proposed")).toBeTruthy();
    expect(within(review).getByTestId("diff-patch").textContent).toContain(
      "B's waiting proposal.",
    );

    await releaseGeneration(0);
    await confirmationRead;

    expect(screen.getByRole("dialog", { name: "other-skill" })).toBe(review);
    expect(within(review).getByTestId("diff-patch").textContent).toContain(
      "B's waiting proposal.",
    );
    expect(screen.queryByRole("dialog", { name: "notes" })).toBeNull();
  });

  it("clears the page's list when the confirmation is refused, and a read from before the press cannot bring it back", async () => {
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    const listProgress = queryReadProgress(
      mounted.harness.queryClient,
      listKey,
    );
    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    const firstRequest = waitForListRequest();
    window.dispatchEvent(new Event("focus"));
    await firstRequest;
    refusing = true;
    listGeneration = 1;

    const secondRequest = waitForListRequest();
    const reviewId = useSettingsOpenIntentStore.getState().lastId + 1;
    const confirmationRead = waitForConfirmationRead(
      mounted.harness.queryClient,
      reviewId,
    );
    act(() => armNotes());
    await secondRequest;
    await releaseGeneration(1);
    await confirmationRead;

    expect(await screen.findByText(REFUSED)).toBeTruthy();
    // The read from before the press, which the refusal dropped, answers
    // last.
    await releaseGeneration(0);
    await waitForQueryRead(mounted.harness.queryClient, listKey, listProgress);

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
    const firstRequest = waitForListRequest();
    const firstReviewId = useSettingsOpenIntentStore.getState().lastId + 1;
    const firstConfirmation = waitForConfirmationRead(
      mounted.harness.queryClient,
      firstReviewId,
    );
    act(() => armNotes());
    await firstRequest;
    listGeneration = 1;
    const secondRequest = waitForListRequest();
    const secondConfirmation = waitForConfirmationRead(
      mounted.harness.queryClient,
      firstReviewId + 1,
    );
    act(() => armNotes());
    await secondRequest;

    await releaseGeneration(0);
    await firstConfirmation;
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    await releaseGeneration(1);
    await secondConfirmation;

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("does not open a review from a list read that was already in flight", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await openDeleted(user);
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    const listProgress = queryReadProgress(
      mounted.harness.queryClient,
      listKey,
    );
    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    const firstRequest = waitForListRequest();
    window.dispatchEvent(new Event("focus"));
    await firstRequest;
    shell.skills = [skillWith([])];
    listGeneration = 1;

    const confirmationId = useSettingsOpenIntentStore.getState().lastId + 1;
    const secondRequest = waitForListRequest();
    const confirmationRead = waitForConfirmationRead(
      mounted.harness.queryClient,
      confirmationId,
    );
    act(() => armNotes());
    await secondRequest;
    await releaseGeneration(0);
    await waitForQueryRead(mounted.harness.queryClient, listKey, listProgress);

    expect(screen.queryByRole("dialog")).toBeNull();
    await releaseGeneration(1);
    await confirmationRead;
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
    observeListRequests(mounted.harness, shell);
    const confirmationId = useSettingsOpenIntentStore.getState().lastId + 1;
    const requestArrived = waitForListRequest();
    const confirmationRead = waitForConfirmationRead(
      mounted.harness.queryClient,
      confirmationId,
    );

    act(() => armNotes());
    await requestArrived;
    await user.click(screen.getByRole("tab", { name: /^Deleted/ }));
    release();
    await confirmationRead;
    await user.click(screen.getByRole("tab", { name: /^Skills/ }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "Search skills" }),
    ).toBeTruthy();
  });

  it("keeps a built-in opened from Needs approval when the bell read returns", async () => {
    const user = userEvent.setup();
    const builtInChange = waitingChange({
      version: "built-in-w1",
      name: "traycer-review",
    });
    const builtIn = listedSkill({
      skillId: "traycer-review",
      builtIn: { name: "traycer-review", settled: "app-v0" },
      shared: "app-v0",
      frozen: true,
      inUse: null,
      waiting: [builtInChange],
    });
    const shell = new SkillStoreShell();
    shell.skills = [builtIn];
    const mounted = mountSkillsPageWithHandlers(shell, "team", "admin", {
      "environment.host.list": () => ({ hosts: [reachableHost] }),
      "environment.builtInSkills.list": () => ({
        outcome: "listed",
        release: "app-v1",
        skills: [
          {
            id: "traycer-review",
            name: "traycer-review",
            description: "Review instructions.",
          },
        ],
      }),
      "environment.builtInSkills.read": ({ name }) => ({
        outcome: "read",
        id: name,
        release: "app-v1",
        files: [
          {
            path: "SKILL.md",
            content: btoa(
              `---\nname: ${name}\ndescription: Review instructions.\n---\nShipped instructions.\n`,
            ),
          },
        ],
      }),
    });
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    holdSnapshots(mounted.harness, shell);
    holdLists = true;
    const reviewId = useSettingsOpenIntentStore.getState().lastId + 1;
    const requestArrived = waitForListRequest();
    const confirmationRead = waitForConfirmationRead(
      mounted.harness.queryClient,
      reviewId,
    );

    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "traycer-review",
        opens: { kind: "review", version: "built-in-w1" },
      }),
    );
    await requestArrived;
    await user.click(
      within(strip).getByRole("button", { name: "traycer-review" }),
    );

    await waitFor(() => {
      expect(
        screen
          .getByRole("tab", { name: /^Skills/, hidden: true })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    const detail = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    await releaseGeneration(0);
    await confirmationRead;

    expect(
      screen
        .getByRole("tab", { name: /^Skills/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByRole("dialog", { name: "traycer-review" })).toBe(detail);
    expect(
      within(detail).queryByRole("button", { name: "Decline" }),
    ).toBeNull();
  });

  it("drops the open when another person is signed in before it is confirmed", async () => {
    const user = userEvent.setup();
    const shell = shellWith([CHANGE]);
    const mounted = mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    await openDeleted(user);
    const listKey = skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID);
    await waitForQueryCache(mounted.harness.queryClient, listKey, () => {
      const state = mounted.harness.queryClient.getQueryState(listKey);
      return state?.status === "success" && state.fetchStatus === "idle";
    });
    holdSnapshots(mounted.harness, shell);
    holdLists = true;

    const confirmationId = useSettingsOpenIntentStore.getState().lastId + 1;
    const firstRequest = waitForListRequest();
    const confirmationRead = waitForConfirmationRead(
      mounted.harness.queryClient,
      confirmationId,
    );
    act(() => armNotes());
    await firstRequest;

    listGeneration = 1;
    shell.skills = [skillWith([])];
    holdLists = false;
    const newUserListKey = skillStoreQueryKeys.list("user-b", ENVIRONMENT_ID);
    const newUserRequest = waitForListRequest();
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
    await newUserRequest;
    await waitForQueryCache(mounted.harness.queryClient, newUserListKey, () => {
      const state = mounted.harness.queryClient.getQueryState(newUserListKey);
      return state?.status === "success" && state.fetchStatus === "idle";
    });
    await releaseGeneration(0);
    await confirmationRead;

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });
});

/** The environment's copy of the built-in traycer-review while it follows the app. */
function followingReview(): ListedSkill {
  return listedSkill({
    skillId: "traycer-review",
    builtIn: { name: "traycer-review", settled: "app-v0" },
    shared: "app-v0",
    inUse: null,
    waiting: [],
  });
}

/** A computer that ships traycer-review, whose built-in list answers once `listed` settles. */
function reviewShippedBy(
  listed: Promise<void>,
): Parameters<typeof mountSkillsPageWithHandlers>[3] {
  return {
    "environment.host.list": () => ({ hosts: [reachableHost] }),
    "environment.builtInSkills.list": async () => {
      await listed;
      return {
        outcome: "listed",
        release: "app-v1",
        skills: [
          {
            id: "traycer-review",
            name: "traycer-review",
            description: "Review instructions.",
          },
        ],
      };
    },
    "environment.builtInSkills.read": ({ name }) => ({
      outcome: "read",
      id: name,
      release: "app-v1",
      files: [
        {
          path: "SKILL.md",
          content: btoa(
            `---\nname: ${name}\ndescription: Review instructions.\n---\nShipped instructions.\n`,
          ),
        },
      ],
    }),
  };
}

describe("a skill opened from a chat's skill card onto the Skills page", () => {
  it("opens the skill itself, with no version asked, when the confirmed list holds it though the page's list predates it", async () => {
    const shell = shellWith([]);
    shell.skills = [draftWith([])];
    mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    shell.skills = [draftWith([]), skillWith([])];

    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "notes",
        opens: { kind: "skill" },
      }),
    );

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("says it changed, and opens nothing, when the skill is not in the list", async () => {
    mountSkillsPage(shellWith([]), "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });

    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "never-listed",
        opens: { kind: "skill" },
      }),
    );

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens a built-in that follows the app, with nothing waiting, as the shipped built-in on the Skills tab", async () => {
    const shell = shellWith([]);
    shell.skills = [skillWith([]), followingReview()];
    mountSkillsPageWithHandlers(
      shell,
      "team",
      "admin",
      reviewShippedBy(Promise.resolve()),
    );
    await screen.findByRole("searchbox", { name: "Search skills" });

    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "traycer-review",
        opens: { kind: "skill" },
      }),
    );

    const detail = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(await within(detail).findByText("Built-in")).toBeTruthy();
    expect(within(detail).queryByText("Customized")).toBeNull();
    expect(
      screen
        .getByRole("tab", { name: /^Skills/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("keeps a built-in asked for by name open until the computer's built-in list answers, then opens it as shipped", async () => {
    const shell = shellWith([]);
    shell.skills = [skillWith([]), followingReview()];
    const shippedAnswer = Promise.withResolvers<void>();
    mountSkillsPageWithHandlers(
      shell,
      "team",
      "admin",
      reviewShippedBy(shippedAnswer.promise),
    );
    await screen.findByRole("searchbox", { name: "Search skills" });
    const confirmation = Promise.withResolvers<SkillListAnswer | undefined>();
    reviewConfirmation.onConfirmation = confirmation.resolve;

    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "traycer-review",
        opens: { kind: "skill" },
      }),
    );
    await act(async () => {
      await confirmation.promise;
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => shippedAnswer.resolve());

    const detail = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(await within(detail).findByText("Built-in")).toBeTruthy();
    expect(within(detail).queryByText("Customized")).toBeNull();
  });

  it("opens a removed built-in with a waiting restore as that change's comparison, the one the Needs approval strip opens, and does not say it changed", async () => {
    const user = userEvent.setup();
    const restore = waitingChange({
      version: "restore-v1",
      name: "traycer-removed",
      by: byBot("Scribe"),
    });
    const shell = shellWith([]);
    shell.skills = [
      skillWith([]),
      listedSkill({
        skillId: "copy-removed",
        builtIn: { name: "traycer-removed", settled: "marker-v1" },
        shared: "gone-v1",
        inUse: null,
        waiting: [restore],
      }),
    ];
    shell.addVersion(
      "gone-v1",
      { "SKILL.md": "The deleted built-in copy.\n" },
      { name: "traycer-removed", gone: true },
    );
    shell.addVersion(
      "restore-v1",
      { "SKILL.md": "The restored built-in copy.\n" },
      { name: "traycer-removed" },
    );
    const removed = deletedSkill({
      skillId: "copy-removed",
      name: "traycer-removed",
      builtIn: true,
    });
    shell.deleted = [
      {
        ...removed,
        deleted: { ...removed.deleted, version: "gone-v1" },
        restore: "marker-v1",
      },
    ];
    // The catalog no longer ships the removed built-in, so it has no entry to open by name.
    mountSkillsPageWithHandlers(
      shell,
      "team",
      "admin",
      shippedSkillsHandlers([
        { name: "traycer-review", description: "Review instructions." },
      ]),
    );
    await screen.findByRole("region", { name: "Needs approval" });

    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId: "copy-removed",
        opens: { kind: "skill" },
      }),
    );

    // The decision on Scribe's restore, as the strip's name opens it.
    const comparison = await screen.findByRole("dialog", {
      name: "traycer-removed",
    });
    expect(within(comparison).getByText(/Change from Scribe/)).toBeTruthy();
    expect(
      within(comparison).getByRole("button", { name: "Accept" }),
    ).toBeTruthy();
    expect(
      within(comparison).getByRole("button", { name: "Decline" }),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("tab", { name: /^Skills/, hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryByText(CHANGED)).toBeNull();

    await user.click(within(comparison).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(
      within(strip).getByRole("button", { name: "traycer-removed" }),
    );
    const fromStrip = await screen.findByRole("dialog", {
      name: "traycer-removed",
    });
    expect(within(fromStrip).getByText(/Change from Scribe/)).toBeTruthy();
    expect(
      within(fromStrip).getByRole("button", { name: "Accept" }),
    ).toBeTruthy();
    expect(
      within(fromStrip).getByRole("button", { name: "Decline" }),
    ).toBeTruthy();
  });
});

describe("a skill's History opened from a chat's skill card onto the Skills page", () => {
  /**
   * `notes` was removed by Dana (`notes-gone`) and sits under Deleted; v1 is
   * what Restore brings back. Another skill keeps the list from being empty.
   */
  function shellWithNotesRemoved(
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
    act(() =>
      armSkillReviewOpenIntent({
        environmentId: ENVIRONMENT_ID,
        skillId,
        opens: { kind: "history", version },
      }),
    );
  }

  it.each([
    { asked: "v1", chosen: /First draft/ },
    { asked: "notes-gone", chosen: /Removed/ },
  ])(
    "opens a skill under Deleted as the removed skill on its History, with the entry for $asked chosen",
    async ({ asked, chosen }) => {
      mountSkillsPage(shellWithNotesRemoved([], "v1"), "team", "admin");
      await screen.findByRole("searchbox", { name: "Search skills" });

      askHistoryOf("notes", asked);

      const dialog = await screen.findByRole("dialog", { name: "notes" });
      expect(
        within(dialog).getByText(
          "Removed by Dana · 3h. Agents no longer use it.",
        ),
      ).toBeTruthy();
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
      expect(screen.queryByText(CHANGED)).toBeNull();
    },
  );

  it("opens a skill under Deleted that the list still holds for a change waiting on its restore", async () => {
    const restoreWaits = listedSkill({
      skillId: "notes",
      shared: "notes-gone",
      inUse: null,
      waiting: [waitingChange({ version: "restore-w1", name: "notes" })],
    });
    mountSkillsPage(
      shellWithNotesRemoved([restoreWaits], null),
      "team",
      "admin",
    );
    await screen.findByRole("searchbox", { name: "Search skills" });

    askHistoryOf("notes", "notes-gone");

    const dialog = await screen.findByRole("dialog", { name: "notes" });
    expect(
      within(dialog).getByText(
        "Removed by Dana · 3h. Agents no longer use it.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("waits for the Deleted read before saying it changed, then opens the skill it holds", async () => {
    const shell = shellWithNotesRemoved([], "v1");
    const releaseDeleted = shell.hold("deleted");
    const mounted = mountSkillsPage(shell, "team", "admin");
    const confirmationRead = waitForConfirmationRead(
      mounted.harness.queryClient,
      useSettingsOpenIntentStore.getState().lastId + 1,
    );

    askHistoryOf("notes", "notes-gone");
    await act(async () => {
      await confirmationRead;
    });

    // The list, read again for the ask, has no such skill; Deleted may.
    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    releaseDeleted();
    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("says it changed, and opens nothing, once Deleted is read and holds no such skill either", async () => {
    const shell = shellWithNotesRemoved([], "v1");
    shell.deleted = [];
    mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });

    askHistoryOf("notes", "notes-gone");

    expect(await screen.findByText(CHANGED)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reads Deleted again for the ask, so a skill removed since the page last read it opens as removed", async () => {
    const shell = shellWithNotesRemoved([], "v1");
    const removedLater = shell.deleted;
    shell.deleted = [];
    mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
    shell.deleted = removedLater;

    askHistoryOf("notes", "notes-gone");

    expect(await screen.findByRole("dialog", { name: "notes" })).toBeTruthy();
    expect(screen.queryByText(CHANGED)).toBeNull();
  });

  it("opens a built-in that follows the app on its History, with the change asked for chosen", async () => {
    const shell = shellWith([]);
    shell.skills = [skillWith([]), followingReview()];
    shell.histories.set("traycer-review", [
      historyVersion({
        version: "ours-v1",
        by: byPerson("Dana"),
        reason: "Customized steps",
        at: minutesAgo(5 * 60),
      }),
      historyVersion({
        version: "app-v0",
        by: BY_TRAYCER,
        reason: "Back to Traycer's text",
        at: minutesAgo(60),
      }),
    ]);
    for (const version of ["ours-v1", "app-v0"])
      shell.addVersion(version, { "SKILL.md": `${version} text\n` }, {});
    mountSkillsPageWithHandlers(
      shell,
      "team",
      "admin",
      reviewShippedBy(Promise.resolve()),
    );
    await screen.findByRole("searchbox", { name: "Search skills" });

    askHistoryOf("traycer-review", "ours-v1");

    const detail = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(
      within(detail)
        .getByRole("tab", { name: "History" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    await waitFor(() =>
      expect(
        within(detail)
          .getByRole("button", { name: /Customized steps/ })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
  });

  it("opens the dialog of a skill that is already open afresh, on the version a second card asks of it", async () => {
    const user = userEvent.setup();
    const shell = shellWith([]);
    shell.histories.set("notes", [
      historyVersion({ version: "v1", reason: "First draft" }),
      historyVersion({ version: "v2", reason: "Second draft" }),
    ]);
    shell.addVersion("v2", { "SKILL.md": "second line\n" }, { name: "notes" });
    mountSkillsPage(shell, "team", "admin");
    await screen.findByRole("searchbox", { name: "Search skills" });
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
    expect(screen.queryByText(CHANGED)).toBeNull();
  });
});
