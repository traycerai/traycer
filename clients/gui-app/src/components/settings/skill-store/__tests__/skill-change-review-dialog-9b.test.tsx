import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  requireViewingHostClient,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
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
  byPerson,
  deletedSkill,
  diffLines,
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  mountSkillsPageWithHandlers,
  needsApprovalRowButton,
  queryNeedsApprovalRowButton,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type Place,
  type WaitingChange,
} from "./skill-store-test-support";

const personalHost = vi.hoisted(() => ({ hosts: [] as HostScopeOption[] }));
const routerNavigation = vi.hoisted(() => ({
  navigate: vi.fn(() => Promise.resolve()),
}));
const originalMatchMedia = window.matchMedia.bind(window);
const REVIEW_HOST = { ...reachableHost, hostId: "mock-remote" };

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

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireViewingHostClient(),
}));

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

const FILED_BY_TRAYCER = { person: null, bot: null, traycer: true } as const;

function builtinSkill(
  waiting: readonly WaitingChange[],
  fields: Partial<ListedSkill>,
): ListedSkill {
  return listedSkill({
    skillId: "traycer-review",
    builtIn: { name: "traycer-review", settled: "app-v0" },
    frozen: true,
    shared: "ours-v1",
    inUse: {
      version: "ours-v1",
      name: "traycer-review",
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
    { name: "traycer-review" },
  );
  shell.addVersion(
    "app-v0",
    { "SKILL.md": "the settled wording\n" },
    { name: "traycer-review" },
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

function mountReviewPage(shell: SkillStoreShell): TeamPageHarness {
  return mountSkillsPageWithHandlers(shell, "team", "admin", {
    "environment.host.list": () => ({ hosts: [REVIEW_HOST] }),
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
  }).harness;
}

function traycerUpdate(version: string): WaitingChange {
  return waitingChange({
    version,
    name: "traycer-review",
    by: FILED_BY_TRAYCER,
    reason: "",
    at: minutesAgo(10),
  });
}

/** A copy of traycer-review a person made under another name, which still follows Traycer's. */
function copyUnderAnotherName(waiting: readonly WaitingChange[]): ListedSkill {
  return builtinSkill(waiting, {
    skillId: "review-ours",
    builtIn: null,
    followsBuiltIn: "traycer-review",
    inUse: {
      version: "ours-v1",
      name: "review-ours",
      description: "our current wording",
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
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
  const strip = await screen.findByRole("region", { name: "Needs approval" });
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

describe("Traycer's update review", () => {
  it.each([
    {
      button: "Keep yours",
      resultVersion: "ours-v1",
      reason: "Declined",
      hint: "Keeps yours.",
      takeTraycer: false,
    },
    {
      button: "Take Traycer's",
      resultVersion: "traycer-v1",
      reason: "Accepted",
      hint: "Replaces yours with Traycer's.",
      takeTraycer: true,
    },
  ] as const)(
    "$button reconciles the update to the selected version",
    async ({ button, resultVersion, reason, hint, takeTraycer }) => {
      const change = traycerUpdate("traycer-v1");
      const other = ordinaryWaitingSkill();
      const shell = shellWith(builtinSkill([change], {}), other);
      const reconciledVersion = "reconciled-v2";
      shell.onWrite = () => {
        shell.skills = [
          builtinSkill([], {
            builtIn: { name: "traycer-review", settled: "traycer-v1" },
            shared: reconciledVersion,
            inUse: takeTraycer
              ? null
              : {
                  version: reconciledVersion,
                  name: "traycer-review",
                  description: "our current wording",
                  places: [{ kind: "environment" }],
                  changedAt: minutesAgo(20),
                },
          }),
          other,
        ];
        return answered({
          outcome: "live",
          skillId: "traycer-review",
          version: reconciledVersion,
        });
      };
      mountReviewPage(shell);
      const user = userEvent.setup();
      const review = await openReview(user, "traycer-review");

      const choice = within(review).getByRole("button", { name: button });
      await waitFor(() => {
        if (choice.hasAttribute("disabled"))
          throw new Error("Review choice is disabled");
      });
      await user.hover(choice);
      expect(await screen.findByText(hint)).toBeTruthy();
      await user.click(choice);

      await waitFor(() => {
        expect(shell.writes()).toEqual([
          {
            kind: "reconcile",
            skillId: "traycer-review",
            base: "ours-v1",
            replaced: ["traycer-v1"],
            result: { version: resultVersion },
            reason,
            frozen: null,
          },
        ]);
      });
      await waitFor(() => {
        const strip = screen.getByRole("region", { name: "Needs approval" });
        expect(
          queryNeedsApprovalRowButton(strip, "traycer-review", false),
        ).toBeNull();
        expect(
          needsApprovalRowButton(strip, "another-skill", false),
        ).toBeTruthy();
      });
      // Taking Traycer's leaves the built-in following the app, not customized.
      const row = await findListRow("traycer-review");
      expect(within(row).queryByText("Customized") !== null).toBe(!takeTraycer);
    },
  );

  it("keeps a built-in when its last wait settles, but drops a waiting-only ordinary skill", async () => {
    const agentProposal = waitingChange({
      version: "agent-v1",
      name: "traycer-review",
      by: byBot("Scribe"),
    });
    const builtIn = builtinSkill([agentProposal], {
      shared: "app-v0",
      inUse: null,
      frozen: true,
    });
    const ordinary = listedSkill({
      skillId: "new-ordinary",
      shared: null,
      inUse: null,
      waiting: [
        waitingChange({ version: "ordinary-waiting", name: "new-ordinary" }),
      ],
    });
    const settledBuiltIn = builtinSkill([], {
      builtIn: { name: "traycer-review", settled: "app-v0" },
      frozen: true,
      shared: "settled-v2",
      inUse: null,
    });
    const shell = shellWith(builtIn, ordinary);
    shell.addVersion(
      "settled-v2",
      { "SKILL.md": "the settled wording\n" },
      { name: "traycer-review" },
    );
    let releaseList = (): void => {
      throw new Error("The list read is not held.");
    };
    const harness = mountReviewPage(shell);
    shell.onWrite = (operation) => {
      const skillId = String(operation.skillId);
      releaseList = shell.hold("list");
      if (skillId === "traycer-review") {
        shell.skills = [settledBuiltIn, ordinary];
      } else {
        shell.skills = [settledBuiltIn];
      }
      return answered({
        outcome: "live",
        skillId,
        version: skillId === "traycer-review" ? "settled-v2" : "ordinary-v2",
      });
    };
    const user = userEvent.setup();
    const builtInReview = await openReview(user, "traycer-review");
    const declineAgent = within(builtInReview).getByRole("button", {
      name: "Decline",
    });
    await waitFor(() => {
      if (declineAgent.hasAttribute("disabled"))
        throw new Error("Review choice is disabled");
    });
    const beforeBuiltInWrite = shell.callsTo("list").length;
    await user.click(declineAgent);
    await waitFor(() =>
      expect(shell.callsTo("list").length).toBeGreaterThan(beforeBuiltInWrite),
    );
    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    expect(shell.writes()[0]).toEqual({
      kind: "reconcile",
      skillId: "traycer-review",
      base: "app-v0",
      replaced: ["agent-v1"],
      result: { version: "app-v0" },
      reason: "Declined",
      frozen: null,
    });

    // The review moves on only once the list is read again, which is held
    // here, so it still shows the declined change. Closing it shows the page
    // as the decision left it.
    await user.click(
      within(builtInReview).getByRole("button", { name: "Close" }),
    );
    await waitFor(() => {
      const strip = screen.getByRole("region", { name: "Needs approval" });
      expect(
        queryNeedsApprovalRowButton(strip, "traycer-review", false),
      ).toBeNull();
      expect(within(strip).getByText("new-ordinary")).toBeTruthy();
    });
    const retainedBuiltIn = await findListRow("traycer-review");
    expect(within(retainedBuiltIn).getByText("Built-in")).toBeTruthy();
    expect(within(retainedBuiltIn).queryByLabelText("Frozen")).toBeNull();
    await user.click(retainedBuiltIn);
    const followingDetail = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(
      within(followingDetail).getByRole("tab", { name: "History" }),
    ).toBeTruthy();
    await user.click(
      within(followingDetail).getByRole("button", { name: "Close" }),
    );
    releaseList();
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        )?.fetchStatus,
      ).toBe("idle");
    });

    await user.click(screen.getByRole("tab", { name: /^Skills/ }));
    const ordinaryStrip = await screen.findByRole("region", {
      name: "Needs approval",
    });
    await user.click(
      needsApprovalRowButton(ordinaryStrip, "new-ordinary", false),
    );
    const ordinaryReview = await screen.findByRole("dialog");
    const declineOrdinary = within(ordinaryReview).getByRole("button", {
      name: "Decline",
    });
    await waitFor(() => {
      if (declineOrdinary.hasAttribute("disabled"))
        throw new Error("Review choice is disabled");
    });
    const beforeOrdinaryWrite = shell.callsTo("list").length;
    await user.click(declineOrdinary);
    await waitFor(() =>
      expect(shell.callsTo("list").length).toBeGreaterThan(beforeOrdinaryWrite),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull();
      expect(screen.getByText("Nothing here yet.")).toBeTruthy();
    });
    releaseList();
  });

  it("compares the current copy with Traycer's update, then the settled marker with the update", async () => {
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

    expect(await within(review).findByText("Yours")).toBeTruthy();
    expect(within(review).getByText("Traycer's")).toBeTruthy();
    expect(within(review).queryByText(/Already in use on/)).toBeNull();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["our current wording"],
        added: ["traycer-v1 wording"],
      });
    });

    await user.click(
      within(review).getByRole("button", { name: "Traycer's changes" }),
    );

    expect(await within(review).findByText("Before")).toBeTruthy();
    expect(within(review).getByText("Now")).toBeTruthy();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["the settled wording"],
        added: ["traycer-v1 wording"],
      });
    });
  });

  it("opens the next Traycer update against yours, whichever comparison the last one was on, and cannot take it until it is drawn", async () => {
    const reviewUpdate = { ...traycerUpdate("traycer-v1"), at: minutesAgo(60) };
    const planUpdate = {
      ...traycerUpdate("plan-v1"),
      name: "traycer-plan",
      at: minutesAgo(30),
    };
    const shell = shellWith(
      builtinSkill([reviewUpdate], {}),
      builtinSkill([planUpdate], {
        skillId: "traycer-plan",
        builtIn: { name: "traycer-plan", settled: "plan-v0" },
        shared: "plan-ours-v1",
        inUse: {
          version: "plan-ours-v1",
          name: "traycer-plan",
          description: "our plan wording",
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(10),
        },
      }),
    );
    shell.addVersion(
      "plan-ours-v1",
      { "SKILL.md": "our plan wording\n" },
      { name: "traycer-plan" },
    );
    shell.addVersion(
      "plan-v0",
      { "SKILL.md": "the settled plan wording\n" },
      { name: "traycer-plan" },
    );
    mountReviewPage(shell);
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");
    await user.click(
      within(review).getByRole("button", { name: "Traycer's changes" }),
    );
    await waitFor(() => {
      expect(diffLines().removed).toEqual(["the settled wording"]);
    });
    const draw = holdDrawing();

    await user.click(
      within(review).getByRole("button", { name: "Next change" }),
    );

    const next = await screen.findByRole("dialog", { name: "traycer-plan" });
    expect(
      within(next)
        .getByRole("button", { name: "Against yours" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["our plan wording"],
        added: ["plan-v1 wording"],
      });
    });
    expect(
      within(next)
        .getByRole("button", { name: "Take Traycer's" })
        .hasAttribute("disabled"),
    ).toBe(true);

    draw();

    await waitFor(() => {
      expect(
        within(next)
          .getByRole("button", { name: "Take Traycer's" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
  });

  it.each([
    { button: "Decline both", resultVersion: "ours-v1", reason: "Declined" },
    {
      button: "Accept Scribe's",
      resultVersion: "agent-v1",
      reason: "Accepted",
    },
  ] as const)(
    "settling a competing review with $button also settles the waiting Traycer update",
    async ({ button, resultVersion, reason }) => {
      const agentChange = waitingChange({
        version: "agent-v1",
        name: "traycer-review",
        by: byBot("Scribe"),
        at: minutesAgo(60),
      });
      const traycerChange = traycerUpdate("traycer-v1");
      const sibling = ordinaryWaitingSkill();
      const shell = shellWith(
        builtinSkill([agentChange, traycerChange], {}),
        sibling,
      );
      const reconciledVersion = "reconciled-v2";
      shell.onWrite = () => {
        shell.skills = [
          builtinSkill([], {
            builtIn: { name: "traycer-review", settled: "traycer-v1" },
            shared: reconciledVersion,
            inUse: {
              version: reconciledVersion,
              name: "traycer-review",
              description:
                resultVersion === "ours-v1"
                  ? "our current wording"
                  : "agent-v1 wording",
              places: [{ kind: "environment" }],
              changedAt: minutesAgo(20),
            },
          }),
          sibling,
        ];
        return answered({
          outcome: "live",
          skillId: "traycer-review",
          version: reconciledVersion,
        });
      };
      mountReviewPage(shell);
      const user = userEvent.setup();
      const review = await openReview(user, "traycer-review");

      expect(
        within(review).getByText("Accepting one drops the other."),
      ).toBeTruthy();
      expect(within(review).queryByText(/Either choice drops/)).toBeNull();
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
            skillId: "traycer-review",
            base: "ours-v1",
            replaced: ["agent-v1", "traycer-v1"],
            result: { version: resultVersion },
            reason,
            frozen: null,
          },
        ]);
      });
      // The decision settled both of the skill's changes, so the review passes
      // over the Traycer update and moves on to the sibling's change.
      const movedOn = await screen.findByRole("dialog", {
        name: "another-skill",
      });
      await user.click(within(movedOn).getByRole("button", { name: "Close" }));
      await waitFor(() => {
        const strip = screen.getByRole("region", { name: "Needs approval" });
        expect(
          queryNeedsApprovalRowButton(strip, "traycer-review", false),
        ).toBeNull();
        expect(
          needsApprovalRowButton(strip, "another-skill", false),
        ).toBeTruthy();
      });
      const retained = await findListRow("traycer-review");
      expect(retained.textContent).toContain(
        resultVersion === "ours-v1"
          ? "our current wording"
          : "agent-v1 wording",
      );
    },
  );

  it("shows no decision to someone who is not a reviewer", async () => {
    const shell = shellWith(
      builtinSkill([traycerUpdate("traycer-v1")], { reviewer: false }),
    );
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

    expect(
      within(review).queryByRole("button", { name: "Keep yours" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Take Traycer's" }),
    ).toBeNull();
    expect(within(review).getByText("Waiting for an admin")).toBeTruthy();
  });

  it("opens a fresh host-pinned landing draft with the approved request and leaves it unsent", async () => {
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
    const sibling = ordinaryWaitingSkill();
    const shell = shellWith(
      builtinSkill([traycerUpdate("traycer-v1")], {}),
      sibling,
    );
    const harness = mountReviewPage(shell);
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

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
    const draft = useLandingDraftStore.getState().drafts[0];
    expect(draft).toMatchObject({
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Traycer updated traycer-review, which we changed. Merge Traycer's update into ours and show me the result before you save it.",
              },
            ],
          },
        ],
      },
      namedHostId: "my-computer",
      closed: false,
    });
    expect(shell.writes()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();

    shell.skills = [
      builtinSkill([], {
        builtIn: { name: "traycer-review", settled: "traycer-v1" },
        shared: "merged-v2",
        inUse: {
          version: "merged-v2",
          name: "traycer-review",
          description: "Saved merged copy.",
          places: [{ kind: "environment" }],
          changedAt: minutesAgo(1),
        },
      }),
      sibling,
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });
    const merged = await findListRow("traycer-review");
    expect(merged.textContent).toContain("Saved merged copy.");
    const approvals = await screen.findByRole("region", {
      name: "Needs approval",
    });
    expect(
      queryNeedsApprovalRowButton(approvals, "traycer-review", false),
    ).toBeNull();
    expect(
      needsApprovalRowButton(approvals, "another-skill", false),
    ).toBeTruthy();
  });

  it("names the built-in and the copy in the request it writes for a copy made under another name", async () => {
    reachPersonalComputer();
    const shell = shellWith(
      copyUnderAnotherName([
        { ...traycerUpdate("traycer-v1"), name: "review-ours" },
      ]),
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "review-ours");

    await user.click(await enabledMergeButton(review));

    await waitFor(() => {
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    });
    expect(useLandingDraftStore.getState().drafts[0]).toMatchObject({
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Traycer updated traycer-review, which review-ours was made from. Merge Traycer's update into review-ours and show me the result before you save it.",
              },
            ],
          },
        ],
      },
      namedHostId: "my-computer",
    });
    expect(shell.writes()).toEqual([]);
  });

  it("names the shared copy when the local copy has an unapproved rename", async () => {
    reachPersonalComputer();
    const original = copyUnderAnotherName([
      { ...traycerUpdate("traycer-v1"), name: "review-for-payments" },
    ]);
    if (original.inUse === null) throw new Error("No in-use copy");
    const shell = shellWith({
      ...original,
      inUse: { ...original.inUse, name: "review-for-invoices" },
    });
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
    ).toContain("Merge Traycer's update into review-for-payments");
  });

  it("does not show a scope move from a stale waiting update", async () => {
    const bot = { kind: "bot", chatId: "bot-1", name: "Review bot" } as const;
    const skill = copyUnderAnotherName([
      { ...traycerUpdate("traycer-v1"), name: "review-ours" },
    ]);
    const shell = shellWith(skill);
    shell.addVersion(
      "ours-v1",
      { "SKILL.md": "our current wording\n" },
      { name: "review-ours", places: [bot] },
    );
    shell.addVersion(
      "traycer-v1",
      { "SKILL.md": "traycer-v1 wording\n" },
      { name: "review-ours", places: [{ kind: "environment" }] },
    );
    mountSkillsPage(shell, "team", "admin");
    const review = await openReview(userEvent.setup(), "review-ours");
    await within(review).findByText("Yours");
    await waitFor(() =>
      expect(diffLines().added).toEqual(["traycer-v1 wording"]),
    );
    expect(within(review).queryByText(/Moves it from/)).toBeNull();
  });

  it("disables Merge with an agent with a tooltip when no personal computer is available", async () => {
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

    const take = within(review).getByRole("button", {
      name: "Take Traycer's",
    });
    await waitFor(() => {
      if (take.hasAttribute("disabled"))
        throw new Error("Traycer decision is not ready");
    });
    const merge = within(review).getByRole("button", {
      name: "Merge with an agent",
    });
    expect(merge.getAttribute("aria-disabled")).toBe("true");
    expect(merge.getAttribute("aria-description")).toBe(
      "Connect one of your own computers to review with an agent.",
    );
    expect(await tooltipOf(merge)).toBe(
      "Connect one of your own computers to review with an agent.",
    );
    await user.click(merge);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("omits Merge with an agent in the installed mobile app when a personal computer is available", async () => {
    setMobileApp(true);
    reachPersonalComputer();
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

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
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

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
    const shell = shellWith(builtinSkill([traycerUpdate("traycer-v1")], {}));
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

    const take = within(review).getByRole("button", {
      name: "Take Traycer's",
    });
    await waitFor(() => {
      if (take.hasAttribute("disabled"))
        throw new Error("Traycer decision is not ready");
    });
    const merge = within(review).getByRole("button", {
      name: "Merge with an agent",
    });
    expect(merge.getAttribute("aria-disabled")).toBe("true");
    expect(merge.getAttribute("aria-description")).toBe(
      "Connect one of your own computers to review with an agent.",
    );
    await user.click(merge);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("uses two-choice Decline and Accept with Now/Traycer's headings and no merge or compare controls for a Traycer update on an uncustomized Frozen built-in", async () => {
    // Reachable personal computer proves Merge with an agent is omitted because
    // the built-in is uncustomized, not because no computer can open a chat.
    reachPersonalComputer();
    const uncustomizedFrozen = builtinSkill([traycerUpdate("traycer-v1")], {
      mode: "frozen",
      frozen: true,
      shared: "app-v0",
      inUse: null,
    });
    const shell = shellWith(uncustomizedFrozen);
    shell.onWrite = () => {
      shell.skills = [
        builtinSkill([], {
          builtIn: { name: "traycer-review", settled: "traycer-v1" },
          mode: "frozen",
          frozen: true,
          shared: "traycer-v1",
          inUse: null,
        }),
      ];
      return answered({
        outcome: "live",
        skillId: "traycer-review",
        version: "traycer-v1",
      });
    };
    mountReviewPage(shell);
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

    expect(await within(review).findByText("Now")).toBeTruthy();
    expect(within(review).getByText("Traycer's")).toBeTruthy();
    expect(within(review).queryByText("Yours")).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Against yours" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Traycer's changes" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Keep yours" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Take Traycer's" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Merge with an agent" }),
    ).toBeNull();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["the settled wording"],
        added: ["traycer-v1 wording"],
      });
    });

    const accept = within(review).getByRole("button", { name: "Accept" });
    expect(
      within(review).getByRole("button", { name: "Decline" }),
    ).toBeTruthy();
    await waitFor(() => expect(accept.hasAttribute("disabled")).toBe(false));
    await user.click(accept);

    await waitFor(() => {
      expect(shell.writes()).toEqual([
        {
          kind: "reconcile",
          skillId: "traycer-review",
          base: "app-v0",
          replaced: ["traycer-v1"],
          result: { version: "traycer-v1" },
          reason: "Accepted",
          frozen: null,
        },
      ]);
    });
  });

  it("falls back to shared and Now/Traycer's when a built-in becomes uncustomized while Traycer's changes is selected", async () => {
    const change = traycerUpdate("traycer-v1");
    const shell = shellWith(builtinSkill([change], {}));
    shell.addVersion(
      "pinned-v1",
      { "SKILL.md": "pinned wording\n" },
      { name: "traycer-review" },
    );
    const harness = mountReviewPage(shell);
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

    await user.click(
      within(review).getByRole("button", { name: "Traycer's changes" }),
    );
    expect(await within(review).findByText("Before")).toBeTruthy();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["the settled wording"],
        added: ["traycer-v1 wording"],
      });
    });

    shell.skills = [
      builtinSkill([change], {
        mode: "frozen",
        frozen: true,
        shared: "pinned-v1",
        inUse: null,
      }),
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => {
      expect(
        within(review).queryByRole("button", { name: "Traycer's changes" }),
      ).toBeNull();
      expect(
        within(review).queryByRole("button", { name: "Against yours" }),
      ).toBeNull();
    });
    expect(await within(review).findByText("Now")).toBeTruthy();
    expect(within(review).getByText("Traycer's")).toBeTruthy();
    expect(within(review).queryByText("Before")).toBeNull();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["pinned wording"],
        added: ["traycer-v1 wording"],
      });
    });
  });
});

describe("accepting an agent or member change on a Follows skill", () => {
  const TEAM_NOTICE =
    "Accepting moves this skill to Frozen so future changes wait for approval.";
  const PERSONAL_NOTICE =
    "Accepting moves this skill to Frozen so future changes wait for your approval.";

  function followingBuiltIn(
    change: WaitingChange,
    fields: Partial<ListedSkill>,
  ): SkillStoreShell {
    const shell = shellWith(
      builtinSkill([change], {
        mode: "follows",
        frozen: true,
        shared: "app-v0",
        inUse: null,
        ...fields,
      }),
    );
    shell.addVersion(
      change.version,
      change.gone
        ? {}
        : {
            "SKILL.md":
              change.changes?.text === false
                ? "the settled wording\n"
                : "agent edit\n",
          },
      {
        name: "traycer-review",
        gone: change.gone,
        ...(change.changes?.text === false
          ? {
              places: [{ kind: "bot", chatId: "chat-scribe", name: "Scribe" }],
            }
          : {}),
      },
    );
    return shell;
  }

  it("tells a team reviewer that accepting an agent text change moves the skill to Frozen", async () => {
    const change = waitingChange({
      version: "agent-v1",
      name: "traycer-review",
      by: byBot("Scribe"),
      changes: { text: true, places: false },
    });
    mountReviewPage(followingBuiltIn(change, {}));
    const review = await openReview(userEvent.setup(), "traycer-review");

    expect(await within(review).findByText(TEAM_NOTICE)).toBeTruthy();
  });

  it("uses Personal wording when reviewing an agent text change on a Personal Follows skill", async () => {
    const change = waitingChange({
      version: "agent-v1",
      name: "traycer-review",
      environment: { kind: "user", name: null },
      by: byBot("Scribe"),
      changes: { text: true, places: false },
    });
    const shell = followingBuiltIn(change, {
      owner: { kind: "user", name: null },
    });
    mountSkillsPageWithHandlers(shell, "personal", "owner", {
      "environment.host.list": () => ({ hosts: [REVIEW_HOST] }),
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
    });
    const review = await openReview(userEvent.setup(), "traycer-review");

    expect(await within(review).findByText(PERSONAL_NOTICE)).toBeTruthy();
  });

  it.each([
    {
      label: "a places-only change",
      change: waitingChange({
        version: "places-v1",
        name: "traycer-review",
        by: byBot("Scribe"),
        changes: { text: false, places: true },
      }),
      reviewer: true,
      role: "admin",
    },
    {
      label: "a removal",
      change: waitingChange({
        version: "remove-v1",
        name: "traycer-review",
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
        name: "traycer-review",
        by: byBot("Scribe"),
        changes: { text: true, places: false },
      }),
      reviewer: false,
      role: "editor",
    },
  ] as const)(
    "omits the moves-to-Frozen notice for $label",
    async ({ change, reviewer, role }) => {
      const shell = followingBuiltIn(change, { reviewer });
      mountSkillsPageWithHandlers(shell, "team", role, {
        "environment.host.list": () => ({ hosts: [REVIEW_HOST] }),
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
      });
      const review = await openReview(userEvent.setup(), "traycer-review");
      await within(review).findByText(/Change from Scribe/);

      expect(within(review).queryByText(TEAM_NOTICE)).toBeNull();
      expect(within(review).queryByText(PERSONAL_NOTICE)).toBeNull();
    },
  );

  it.each([
    {
      label:
        "omits the moves-to-Frozen notice when restoring Traycer's settled version of a deleted Follows built-in",
      version: "restore-settled-v1",
      text: "the settled wording\n",
      expectsMovesNotice: false,
    },
    {
      label:
        "shows both restore and moves-to-Frozen notices when restoring a customized version of a deleted Follows built-in",
      version: "restore-custom-v1",
      text: "custom restored wording\n",
      expectsMovesNotice: true,
    },
  ] as const)("$label", async ({ version, text, expectsMovesNotice }) => {
    const change = waitingChange({
      version,
      name: "traycer-review",
      by: byBot("Scribe"),
      changes: { text: true, places: false },
    });
    const shell = shellWith(
      builtinSkill([change], {
        mode: "follows",
        frozen: true,
        shared: "gone-v1",
        inUse: null,
      }),
    );
    shell.deleted = [
      deletedSkill({
        skillId: "traycer-review",
        name: "traycer-review",
        deleted: {
          version: "gone-v1",
          by: byPerson("Dana"),
          at: minutesAgo(30),
        },
        restore: "app-v0",
        builtIn: true,
      }),
    ];
    shell.addVersion("gone-v1", {}, { name: "traycer-review", gone: true });
    shell.addVersion(version, { "SKILL.md": text }, { name: "traycer-review" });
    const harness = mountReviewPage(shell);
    const review = await openReview(userEvent.setup(), "traycer-review");

    expect(
      await within(review).findByText("Accepting restores this skill."),
    ).toBeTruthy();
    await waitFor(() => {
      expect(
        harness.queryClient.getQueryState(
          skillStoreQueryKeys.version(
            SIGNED_IN_USER,
            ENVIRONMENT_ID,
            "traycer-review",
            "app-v0",
          ),
        )?.status,
      ).toBe("success");
      expect(diffLines().added).toEqual([text.trim()]);
    });
    if (expectsMovesNotice) {
      expect(await within(review).findByText(TEAM_NOTICE)).toBeTruthy();
    } else {
      expect(within(review).queryByText(TEAM_NOTICE)).toBeNull();
    }
  });

  function reachOnlyFollowsBuiltIn(): SkillStoreShell {
    const change = waitingChange({
      version: "agent-v1",
      name: "traycer-review",
      by: byBot("Scribe"),
      changes: { text: true, places: false },
    });
    const shell = followingBuiltIn(change, { shared: "reach-v1" });
    shell.addVersion(
      "reach-v1",
      { "SKILL.md": "the settled wording\n" },
      {
        name: "traycer-review",
        places: [{ kind: "bot", chatId: "chat-scribe", name: "Scribe" }],
      },
    );
    return shell;
  }

  it("keeps Decline enabled and Accept disabled on a Follows built-in text edit until the settled version resolves and shows the moves-to-Frozen notice", async () => {
    const shell = reachOnlyFollowsBuiltIn();
    const releaseSettled = shell.holdVersion("app-v0");
    try {
      mountReviewPage(shell);
      const review = await openReview(userEvent.setup(), "traycer-review");

      await waitFor(() => {
        expect(diffLines()).toEqual({
          removed: ["the settled wording"],
          added: ["agent edit"],
        });
        expect(
          within(review)
            .getByRole("button", { name: "Decline" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
      expect(within(review).queryByText(TEAM_NOTICE)).toBeNull();
      expect(
        within(review)
          .getByRole("button", { name: "Accept" })
          .hasAttribute("disabled"),
      ).toBe(true);

      releaseSettled();

      expect(await within(review).findByText(TEAM_NOTICE)).toBeTruthy();
      await waitFor(() => {
        expect(
          within(review)
            .getByRole("button", { name: "Accept" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
    } finally {
      releaseSettled();
    }
  });

  it("shows a retryable error while keeping Decline enabled and Accept disabled when the settled version read fails", async () => {
    const shell = reachOnlyFollowsBuiltIn();
    shell.failingVersions.set("app-v0", { kind: "no_response" });
    mountReviewPage(shell);
    const user = userEvent.setup();
    const review = await openReview(user, "traycer-review");

    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["the settled wording"],
        added: ["agent edit"],
      });
      expect(
        within(review)
          .getByRole("button", { name: "Decline" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      await within(review).findByText(
        "Couldn't check whether this changes Traycer's version.",
      ),
    ).toBeTruthy();
    const retry = within(review).getByRole("button", { name: "Retry" });
    expect(
      within(review)
        .getByRole("button", { name: "Accept" })
        .hasAttribute("disabled"),
    ).toBe(true);

    shell.failingVersions.delete("app-v0");
    await user.click(retry);

    await waitFor(() => {
      expect(
        within(review).queryByText(
          "Couldn't check whether this changes Traycer's version.",
        ),
      ).toBeNull();
    });
    expect(await within(review).findByText(TEAM_NOTICE)).toBeTruthy();
    await waitFor(() => {
      expect(
        within(review)
          .getByRole("button", { name: "Accept" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
  });
});

describe("the move line on a built-in's own copy", () => {
  const bot: Place = { kind: "bot", chatId: "chat-scribe", name: "Scribe" };

  /** The review of an agent's change to the built-in's own copy: it moves to the bot, and its text is `text`. */
  async function reviewOfChangeFor(text: string): Promise<HTMLElement> {
    const change = waitingChange({
      version: "w1",
      name: "traycer-review",
      by: byBot("Scribe"),
    });
    const shell = shellWith(builtinSkill([change], {}));
    shell.addVersion(
      "w1",
      { "SKILL.md": text },
      { name: "traycer-review", places: [bot] },
    );
    mountReviewPage(shell);
    return openReview(userEvent.setup(), "traycer-review");
  }

  it("says no move for a change that changes the text with the places, since every other agent keeps Traycer's own", async () => {
    const review = await reviewOfChangeFor("changed wording\n");

    await waitFor(() => expect(diffLines().added).toEqual(["changed wording"]));
    expect(within(review).queryByText(/Moves it from/)).toBeNull();
  });

  it("still says it moves where the skill applies for a change of places alone", async () => {
    const review = await reviewOfChangeFor("our current wording\n");

    expect(
      await within(review).findByText(
        "Moves it from All of Acme to Only Scribe.",
      ),
    ).toBeTruthy();
  });
});
