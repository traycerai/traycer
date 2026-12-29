import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { setMobileApp } from "@/lib/mobile-app";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { holdDrawing } from "./diff-drawing-gate";
import {
  SkillStoreShell,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  answered,
  byBot,
  bySource,
  diffLines,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  queryNeedsApprovalRowButton,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type WaitingChange,
  openNeedsApproval,
} from "./skill-store-test-support";

const personalHost = vi.hoisted(() => ({ hosts: [] as HostScopeOption[] }));
const routerNavigation = vi.hoisted(() => ({
  navigate: vi.fn(() => Promise.resolve()),
}));
const originalMatchMedia = window.matchMedia.bind(window);

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => routerNavigation.navigate,
  useRouter: () => ({
    navigate: routerNavigation.navigate,
    history: { back: vi.fn() },
    state: { location: { state: undefined } },
  }),
  useRouterState: () => false,
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >();
    return {
      ...actual,
      usePersonalHostScope: () => ({ hosts: personalHost.hosts }),
    };
  },
);

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
  __resetTabNavigationControllerForTesting();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  personalHost.hosts = [];
  setMobileApp(false);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
});

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  routerNavigation.navigate.mockClear();
  // Drafts persist per account; the next sign-in would reload the last case's.
  window.localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  personalHost.hosts = [];
  setMobileApp(false);
});

const REPOSITORY = "acme/skills";

/** A skill imported from acme/skills and edited here since, the repository's own text at upstream-v0. */
function editedSkill(
  waiting: readonly WaitingChange[],
  fields: Partial<ListedSkill>,
): ListedSkill {
  return listedSkill({
    skillId: "review-rules",
    mode: "supervised",
    customized: true,
    source: {
      label: REPOSITORY,
      refKind: "branch",
      ref: "main",
      commitSha: "4f2a9c1000000000000000000000000000000000",
      subpath: "",
      settled: "upstream-v0",
    },
    shared: "ours-v1",
    inUse: {
      version: "ours-v1",
      name: "review-rules",
      description: "our current wording",
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
    waiting,
    ...fields,
  });
}

function shellWith(...skills: ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [...skills];
  shell.addVersion(
    "ours-v1",
    { "SKILL.md": "our current wording\n" },
    { name: "review-rules" },
  );
  shell.addVersion(
    "upstream-v0",
    { "SKILL.md": "the repository's wording\n" },
    { name: "review-rules" },
  );
  for (const skill of skills) {
    // A review that steps on to this skill reads its shared copy too.
    if (skill.shared !== null && !shell.versions.has(skill.shared))
      shell.addVersion(
        skill.shared,
        { "SKILL.md": `${skill.skillId} wording\n` },
        { name: skill.skillId },
      );
    for (const change of skill.waiting) {
      shell.addVersion(
        change.version,
        { "SKILL.md": `${change.version} wording\n` },
        { name: change.name },
      );
    }
  }
  return shell;
}

function ordinaryWaitingSkill(): ListedSkill {
  return listedSkill({
    skillId: "another-skill",
    shared: "other-v1",
    inUse: {
      version: "other-v1",
      name: "another-skill",
      description: "Another skill.",
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
    waiting: [
      waitingChange({ version: "other-waiting", name: "another-skill" }),
    ],
  });
}

function repositoryUpdate(version: string): WaitingChange {
  return waitingChange({
    version,
    name: "review-rules",
    by: bySource(REPOSITORY),
    reason: "",
    at: minutesAgo(10),
  });
}

/** One personal computer that a new chat can start on. */
function reachPersonalComputer(): void {
  personalHost.hosts = [hostScopeOptionFixture({ hostId: "my-computer" })];
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: "my-computer",
        kind: "local",
        teamOwned: false,
        route: "direct",
      },
    ],
    localHostId: "my-computer",
    readyComputers: ["my-computer"],
    pool: "disabled",
  });
}

async function openReview(
  user: UserEvent,
  skillId: string,
): Promise<HTMLElement> {
  const strip = await openNeedsApproval();
  await user.click(needsApprovalRowButton(strip, skillId, false));
  return screen.findByRole("dialog");
}

function enabledMergeButton(review: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const merge = within(review).getByRole("button", {
      name: "Merge with an agent",
    });
    expect(merge.hasAttribute("disabled")).toBe(false);
    expect(merge.getAttribute("aria-disabled")).not.toBe("true");
    return merge;
  });
}

describe("a repository's update to a skill edited here", () => {
  it.each([
    {
      button: "Keep yours",
      resultVersion: "ours-v1",
      reason: "Declined",
    },
    {
      button: "Take theirs",
      resultVersion: "upstream-v1",
      reason: "Accepted",
    },
  ] as const)(
    "$button reconciles the update to the selected version",
    async ({ button, resultVersion, reason }) => {
      // The last to decide on, so the review closes after it.
      const update = {
        ...repositoryUpdate("upstream-v1"),
        at: minutesAgo(60),
      };
      const other = ordinaryWaitingSkill();
      const shell = shellWith(editedSkill([update], {}), other);
      shell.onWrite = () => {
        shell.skills = [editedSkill([], { shared: "reconciled-v2" }), other];
        return answered({
          outcome: "live",
          skillId: "review-rules",
          version: "reconciled-v2",
        });
      };
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user, "review-rules");

      const choice = within(review).getByRole("button", { name: button });
      await waitFor(() => {
        if (choice.hasAttribute("disabled"))
          throw new Error("Review choice is disabled");
      });
      expect(
        within(review).getByText("Taking theirs replaces your team's edits."),
      ).toBeTruthy();
      await user.click(choice);

      await waitFor(() => {
        expect(shell.writes()).toEqual([
          {
            kind: "reconcile",
            skillId: "review-rules",
            base: "ours-v1",
            replaced: ["upstream-v1"],
            result: { version: resultVersion },
            reason,
            mode: null,
          },
        ]);
      });
      await waitFor(() => {
        const strip = screen.getByRole("table", { name: "Needs approval" });
        expect(
          queryNeedsApprovalRowButton(strip, "review-rules", false),
        ).toBeNull();
        expect(
          needsApprovalRowButton(strip, "another-skill", false),
        ).toBeTruthy();
      });
    },
  );

  it("opens the next repository update against yours, whichever comparison the last one was on, once it is drawn", async () => {
    const reviewUpdate = {
      ...repositoryUpdate("upstream-v1"),
      at: minutesAgo(30),
    };
    const planUpdate = {
      ...repositoryUpdate("plan-v1"),
      name: "plan-rules",
      at: minutesAgo(60),
    };
    const planSkill = editedSkill([planUpdate], {
      skillId: "plan-rules",
      shared: "plan-ours-v1",
      inUse: {
        version: "plan-ours-v1",
        name: "plan-rules",
        description: "our plan wording",
        places: [{ kind: "environment" }],
        changedAt: minutesAgo(10),
      },
    });
    const shell = shellWith(editedSkill([reviewUpdate], {}), planSkill);
    shell.addVersion(
      "plan-ours-v1",
      { "SKILL.md": "our plan wording\n" },
      { name: "plan-rules" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "review-rules");
    await user.click(
      within(review).getByRole("button", { name: "Their changes" }),
    );
    await waitFor(() => {
      expect(diffLines().removed).toEqual(["the repository's wording"]);
    });
    const draw = holdDrawing();

    await user.click(
      within(review).getByRole("button", { name: "Next change" }),
    );

    // The one before stays on screen until the next is drawn, and neither
    // can be taken.
    await waitFor(() =>
      expect(within(review).getAllByTestId("diff-patch")).toHaveLength(2),
    );
    expect(screen.getByRole("dialog", { name: "review-rules" })).toBe(review);
    expect(diffLines().removed).toEqual(["the repository's wording"]);
    expect(
      within(review)
        .getByRole("button", { name: "Take theirs" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    draw();

    const next = await screen.findByRole("dialog", { name: "plan-rules" });
    expect(
      within(next)
        .getByRole("button", { name: "Against yours" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(diffLines()).toEqual({
      removed: ["our plan wording"],
      added: ["plan-v1 wording"],
    });
    await waitFor(() => {
      expect(
        within(next)
          .getByRole("button", { name: "Take theirs" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
  });

  it.each([
    { button: "Decline both", resultVersion: "ours-v1", reason: "Declined" },
    {
      button: "Approve Scribe's",
      resultVersion: "agent-v1",
      reason: "Accepted",
    },
  ] as const)(
    "settling a competing review with $button also settles the waiting repository update",
    async ({ button, resultVersion, reason }) => {
      const agentChange = waitingChange({
        version: "agent-v1",
        name: "review-rules",
        by: byBot("Scribe"),
        at: minutesAgo(60),
      });
      const sibling = ordinaryWaitingSkill();
      const shell = shellWith(
        editedSkill([agentChange, repositoryUpdate("upstream-v1")], {}),
        sibling,
      );
      shell.onWrite = () => {
        shell.skills = [editedSkill([], { shared: "reconciled-v2" }), sibling];
        return answered({
          outcome: "live",
          skillId: "review-rules",
          version: "reconciled-v2",
        });
      };
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const review = await openReview(user, "review-rules");

      expect(
        within(review).getByText("Approving one drops the other."),
      ).toBeTruthy();
      await user.click(within(review).getByRole("tab", { name: /Scribe/ }));
      const choice = within(review).getByRole("button", { name: button });
      await waitFor(() => {
        if (choice.hasAttribute("disabled"))
          throw new Error("Review choice is disabled");
      });

      await user.click(choice);

      await waitFor(() => {
        expect(shell.writes()).toEqual([
          {
            kind: "reconcile",
            skillId: "review-rules",
            base: "ours-v1",
            replaced: ["agent-v1", "upstream-v1"],
            result: { version: resultVersion },
            reason,
            mode: null,
          },
        ]);
      });
      // The decision settled both of the skill's changes, so the review passes
      // over the repository's update and moves on to the sibling's change.
      expect(
        await screen.findByRole("dialog", { name: "another-skill" }),
      ).toBeTruthy();
    },
  );

  it("shows no decision to someone who is not a reviewer", async () => {
    const shell = shellWith(
      editedSkill([repositoryUpdate("upstream-v1")], { reviewer: false }),
    );
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const review = await openReview(user, "review-rules");

    expect(
      within(review).queryByRole("button", { name: "Keep yours" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Take theirs" }),
    ).toBeNull();
    expect(
      within(review).getByText("Waiting for an admin of Acme."),
    ).toBeTruthy();
  });

  it("opens a fresh host-pinned landing draft with the request and leaves it unsent", async () => {
    personalHost.hosts = [
      hostScopeOptionFixture({
        hostId: "dead-computer",
        isActive: true,
        connectable: true,
      }),
      hostScopeOptionFixture({
        hostId: "my-computer",
        isActive: false,
        connectable: true,
      }),
    ];
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "dead-computer",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: "my-computer",
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
      ],
      localHostId: "my-computer",
      readyComputers: ["my-computer"],
      pool: "disabled",
    });
    authority.goCold("dead-computer");
    const shell = shellWith(
      editedSkill([repositoryUpdate("upstream-v1")], {}),
      ordinaryWaitingSkill(),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "review-rules");

    await user.hover(await enabledMergeButton(review));
    expect(
      await screen.findByText("Opens a new chat with the request written."),
    ).toBeTruthy();
    await user.click(await enabledMergeButton(review));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().activeDraftId).toBe(
        useLandingDraftStore.getState().drafts[0]?.id,
      );
    });
    expect(useLandingDraftStore.getState().drafts[0]).toMatchObject({
      namedHostId: "my-computer",
      closed: false,
    });
    expect(shell.writes()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("names the shared copy when the local copy has an unapproved rename", async () => {
    reachPersonalComputer();
    const shell = shellWith(
      editedSkill(
        [
          {
            ...repositoryUpdate("upstream-v1"),
            name: "review-for-payments",
          },
        ],
        {
          inUse: {
            version: "ours-v1",
            name: "review-for-invoices",
            description: "our current wording",
            places: [{ kind: "environment" }],
            changedAt: minutesAgo(10),
          },
        },
      ),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const releaseDraw = holdDrawing();
    const review = await openReview(user, "review-for-invoices");
    await within(review).findByTestId("diff-patch");
    const pendingMerge = within(review).getByRole("button", {
      name: "Merge with an agent",
    });
    expect(pendingMerge.hasAttribute("disabled")).toBe(true);
    await user.click(pendingMerge);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(shell.writes()).toEqual([]);
    act(() => releaseDraw());

    await user.click(await enabledMergeButton(review));
    await waitFor(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
    );
    expect(
      JSON.stringify(useLandingDraftStore.getState().drafts[0].content),
    ).toContain("Merge its update into ours");
    expect(
      JSON.stringify(useLandingDraftStore.getState().drafts[0].content),
    ).toContain("acme/skills updated review-for-payments");
  });

  it("does not show a scope move from a stale waiting update", async () => {
    const bot = { kind: "bot", chatId: "bot-1", name: "Review bot" } as const;
    const shell = shellWith(editedSkill([repositoryUpdate("upstream-v1")], {}));
    shell.addVersion(
      "ours-v1",
      { "SKILL.md": "our current wording\n" },
      { name: "review-rules", places: [bot] },
    );
    shell.addVersion(
      "upstream-v1",
      { "SKILL.md": "upstream-v1 wording\n" },
      { name: "review-rules", places: [{ kind: "environment" }] },
    );
    mountSkillsPage(shell, "team", "admin");
    const review = await openReview(userEvent.setup(), "review-rules");
    await within(review).findByText("Yours");
    await waitFor(() =>
      expect(diffLines().added).toEqual(["upstream-v1 wording"]),
    );
    expect(within(review).queryByText(/Moves it from/)).toBeNull();
  });

  it("disables Merge with an agent with a tooltip when no personal computer is available", async () => {
    const shell = shellWith(editedSkill([repositoryUpdate("upstream-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "review-rules");

    const take = within(review).getByRole("button", {
      name: "Take theirs",
    });
    await waitFor(() => {
      if (take.hasAttribute("disabled"))
        throw new Error("The decision is not ready");
    });
    const merge = within(review).getByRole("button", {
      name: "Merge with an agent",
    });
    expect(merge.getAttribute("aria-disabled")).toBe("true");
    expect(merge.getAttribute("aria-description")).toBe(
      "Connect one of your own hosts to review with an agent.",
    );
    expect(await tooltipOf(merge)).toBe(
      "Connect one of your own hosts to review with an agent.",
    );
    await user.click(merge);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("omits Merge with an agent in the installed mobile app when a personal computer is available", async () => {
    setMobileApp(true);
    reachPersonalComputer();
    const shell = shellWith(editedSkill([repositoryUpdate("upstream-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "review-rules");

    expect(
      within(review).queryByRole("button", { name: "Merge with an agent" }),
    ).toBeNull();
  });

  it("keeps Merge with an agent in a narrow desktop or phone-sized browser with a reachable personal computer", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches:
          query === "(width < 768px)" || originalMatchMedia(query).matches,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    expect(window.matchMedia("(width < 768px)").matches).toBe(true);
    reachPersonalComputer();
    const shell = shellWith(editedSkill([repositoryUpdate("upstream-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "review-rules");

    expect(
      await within(review).findByRole("button", {
        name: "Merge with an agent",
      }),
    ).toBeTruthy();
  });

  it("disables Merge with an agent when every personal computer is dead", async () => {
    personalHost.hosts = [
      hostScopeOptionFixture({
        hostId: "dead-computer-a",
        isActive: true,
        connectable: true,
      }),
      hostScopeOptionFixture({
        hostId: "dead-computer-b",
        isActive: false,
        connectable: true,
      }),
    ];
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "dead-computer-a",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
        {
          hostId: "dead-computer-b",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      pool: "disabled",
    });
    authority.goCold("dead-computer-a");
    authority.goCold("dead-computer-b");
    const shell = shellWith(editedSkill([repositoryUpdate("upstream-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "review-rules");

    const take = within(review).getByRole("button", {
      name: "Take theirs",
    });
    await waitFor(() => {
      if (take.hasAttribute("disabled"))
        throw new Error("The decision is not ready");
    });
    const merge = within(review).getByRole("button", {
      name: "Merge with an agent",
    });
    expect(merge.getAttribute("aria-disabled")).toBe("true");
    expect(merge.getAttribute("aria-description")).toBe(
      "Connect one of your own hosts to review with an agent.",
    );
    await user.click(merge);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("goes back to comparing with the copy in use when the skill's own edits go away", async () => {
    const update = repositoryUpdate("upstream-v1");
    const shell = shellWith(editedSkill([update], {}));
    shell.addVersion(
      "pinned-v1",
      { "SKILL.md": "unedited wording\n" },
      { name: "review-rules" },
    );
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "review-rules");

    await user.click(
      within(review).getByRole("button", { name: "Their changes" }),
    );
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["the repository's wording"],
        added: ["upstream-v1 wording"],
      });
    });

    shell.skills = [
      editedSkill([update], { customized: false, shared: "pinned-v1" }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => {
      expect(
        within(review).queryByRole("button", { name: "Their changes" }),
      ).toBeNull();
      expect(diffLines()).toEqual({
        removed: ["unedited wording"],
        added: ["upstream-v1 wording"],
      });
    });
  });
});

describe("declining a new skill that only waits", () => {
  it("drops it at once, before the list is read again", async () => {
    const shell = shellWith(
      listedSkill({
        skillId: "new-ordinary",
        shared: null,
        inUse: null,
        waiting: [
          waitingChange({
            version: "ordinary-waiting",
            name: "new-ordinary",
          }),
        ],
      }),
    );
    let releaseList = (): void => {
      throw new Error("The list read is not held.");
    };
    mountSkillsPage(shell, "team", "admin");
    shell.onWrite = () => {
      releaseList = shell.hold("list");
      shell.skills = [];
      return answered({
        outcome: "live",
        skillId: "new-ordinary",
        version: "ordinary-v2",
      });
    };
    const user = userEvent.setup();
    const review = await openReview(user, "new-ordinary");
    const decline = within(review).getByRole("button", { name: "Decline" });
    await waitFor(() => {
      if (decline.hasAttribute("disabled"))
        throw new Error("Review choice is disabled");
    });

    await user.click(decline);

    await waitFor(() => {
      expect(screen.getByText("Nothing to approve.")).toBeTruthy();
    });
    releaseList();
  });
});

describe("accepting an agent or member change on a skill that follows its source", () => {
  const TEAM_NOTICE =
    "Approving moves this skill to Supervised so future changes wait for approval.";
  const PERSONAL_NOTICE =
    "Approving moves this skill to Supervised so future changes wait for your approval.";

  /** The repository's skill as it follows it, with `change` waiting on it. */
  function following(
    change: WaitingChange,
    fields: Partial<ListedSkill>,
  ): SkillStoreShell {
    const shell = shellWith(
      editedSkill([change], {
        mode: "auto_update",
        customized: false,
        ...fields,
      }),
    );
    shell.addVersion(
      change.version,
      change.gone ? {} : { "SKILL.md": "agent edit\n" },
      { name: "review-rules", gone: change.gone },
    );
    return shell;
  }

  it("tells a team reviewer that accepting an agent text change moves the skill to Supervised", async () => {
    const change = waitingChange({
      version: "agent-v1",
      name: "review-rules",
      by: byBot("Scribe"),
      changes: { text: true, places: false },
    });
    mountSkillsPage(following(change, {}), "team", "admin");
    const review = await openReview(userEvent.setup(), "review-rules");

    expect(await within(review).findByText(TEAM_NOTICE)).toBeTruthy();
  });

  it("uses Personal wording when reviewing an agent text change on a Personal following skill", async () => {
    const change = waitingChange({
      version: "agent-v1",
      name: "review-rules",
      environment: { kind: "user", name: null },
      by: byBot("Scribe"),
      changes: { text: true, places: false },
    });
    mountSkillsPage(
      following(change, { owner: { kind: "user", name: null } }),
      "personal",
      "owner",
    );
    const review = await openReview(userEvent.setup(), "review-rules");

    expect(await within(review).findByText(PERSONAL_NOTICE)).toBeTruthy();
  });

  it.each([
    {
      label: "a places-only change",
      change: waitingChange({
        version: "places-v1",
        name: "review-rules",
        by: byBot("Scribe"),
        changes: { text: false, places: true },
      }),
      reviewer: true,
      role: "admin",
    },
    {
      label: "a deletion",
      change: waitingChange({
        version: "remove-v1",
        name: "review-rules",
        by: byBot("Scribe"),
        gone: true,
        changes: { text: true, places: false },
      }),
      reviewer: true,
      role: "admin",
    },
    {
      label: "a non-reviewer viewing a text change",
      change: waitingChange({
        version: "member-v1",
        name: "review-rules",
        by: byBot("Scribe"),
        changes: { text: true, places: false },
      }),
      reviewer: false,
      role: "editor",
    },
  ] as const)(
    "omits the moves-to-Supervised notice for $label",
    async ({ change, reviewer, role }) => {
      mountSkillsPage(following(change, { reviewer }), "team", role);
      const review = await openReview(userEvent.setup(), "review-rules");
      await within(review).findByText(/(Change|Deletion) from Scribe/);

      expect(within(review).queryByText(TEAM_NOTICE)).toBeNull();
      expect(within(review).queryByText(PERSONAL_NOTICE)).toBeNull();
    },
  );
});
