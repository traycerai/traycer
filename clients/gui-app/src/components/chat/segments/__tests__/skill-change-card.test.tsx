import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useQueries } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillsRequestResult } from "@traycer-clients/shared/host-client/skills-request";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import { CourierLine } from "@/components/courier/courier-line";
import { markCourierSkillChange } from "@/components/courier/courier-skills";
import {
  mountTeamPage,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  ENVIRONMENT_ID,
  byAgent,
  byBot,
  byPerson,
  deletedSkill,
  diffLines,
  historyVersion,
  listedSkill,
  minutesAgo,
  mountSkillsPageBesideChat,
  signInAsPerson,
  SIGNED_IN_USER,
  SkillStoreShell,
  unmountSkillsPage,
  waitingChange,
  WHOLE_ENVIRONMENT,
  type ListedSkill,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  changeSkillListsLocally,
  skillListQueryOptions,
  useSkillStoreViewer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { skillListSchema } from "@/lib/skill-store/skill-store-answers";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } =
    await import("@/components/settings/skill-store/__tests__/diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

const TEAM_ENVIRONMENT = "env-a";
const PERSONAL_ENVIRONMENT = "env-personal";
/** Another person's Personal, which a shared task can show a change made in. */
const OTHER_PERSONS_ENVIRONMENT = "env-elsewhere";
/** When the host wrote every card here (epoch ms). */
const WRITTEN_AT = 2_000;

const ENVIRONMENTS: readonly EnvironmentDescriptorV11[] = [
  {
    environmentId: TEAM_ENVIRONMENT,
    ownerKind: "organization",
    ownerId: "team-a",
    roomId: "room-a",
    label: "Acme",
    effectiveRole: "admin",
    kind: "team",
    hostCount: 1,
    providerHandle: "handle-a",
  },
  {
    environmentId: PERSONAL_ENVIRONMENT,
    ownerKind: "user",
    ownerId: "user-me",
    roomId: "room-personal",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount: 1,
    providerHandle: null,
  },
];

const NO_ANSWER: SkillsRequestResult = { kind: "no_response" };
/** The store's answer once the person has lost their seat in the team. */
const REFUSED: SkillsRequestResult = {
  kind: "answered",
  status: 403,
  text: JSON.stringify({ code: "environment_action_forbidden" }),
};

const releases: Array<() => void> = [];

afterEach(() => {
  for (const release of releases.splice(0)) release();
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
});

function change(
  fields: Partial<ToolCallSkillChange> & { readonly skillId: string },
): ToolCallSkillChange {
  return {
    operation: "update",
    environmentId: TEAM_ENVIRONMENT,
    version: `${fields.skillId}-v2`,
    name: fields.skillId,
    waiting: false,
    ...fields,
  };
}

/** The host's card for `skillChange`, in a region named `label`, as the Detailed view draws it. */
function card(label: string, skillChange: ToolCallSkillChange): ReactNode {
  return (
    <section aria-label={label}>
      <ToolSegment
        id={`tool-${label}`}
        toolName="traycer_save_skill"
        managedCommand={null}
        inputSummary={null}
        inputDetail={null}
        error={null}
        agentMessageSend={null}
        agentMessageReceipt={null}
        agentMessageDelivery={null}
        isStreaming={false}
        endState={null}
        stopped={false}
        progress={null}
        backgroundOutput={null}
        backgroundTask={null}
        startedAt={WRITTEN_AT}
        durationMs={null}
        imageResults={[]}
        artifact={null}
        mcpApp={null}
        feedbackDraft={null}
        skillChange={skillChange}
        variant="card"
        headerFindUnitId={null}
      />
    </section>
  );
}

/** The bot view's line for `skillChange`, in a region named `label`. */
function line(label: string, skillChange: ToolCallSkillChange): ReactNode {
  return (
    <section aria-label={label}>
      <CourierLine
        item={markCourierSkillChange({ id: `line-${label}` }, skillChange)}
      />
    </section>
  );
}

/** The page's harness, signed in with `shell` as the store, with nothing rendered yet. */
function prepareHarness(shell: SkillStoreShell): TeamPageHarness {
  const harness = mountTeamPage(poolSource("admin"), {
    "environment.list": () => ({ environments: [...ENVIRONMENTS] }),
  });
  signInAsPerson(harness, shell);
  return harness;
}

function mountCards(shell: SkillStoreShell, cards: ReactNode): TeamPageHarness {
  const harness = prepareHarness(shell);
  render(<harness.Wrapper>{cards}</harness.Wrapper>);
  return harness;
}

/**
 * Draws its children once the person's environments are read: by the time a
 * card shows in a chat the bell has read them, so the card finds them at its
 * first render.
 */
function AfterEnvironmentsRead(props: {
  readonly children: ReactNode;
}): ReactNode {
  const environments = environmentReadData(useEnvironmentListQuery(true));
  return environments === undefined ? null : props.children;
}

/**
 * The bell's hold on the lists it has read: its observers keep them in the
 * cache, where nothing else would (the test client drops an unobserved query
 * at once).
 */
function BellKeepingLists(props: {
  readonly environmentIds: readonly string[];
}): ReactNode {
  const { auth, userId } = useSkillStoreViewer();
  useQueries({
    queries: props.environmentIds.map((environmentId) => ({
      ...skillListQueryOptions(auth, userId, environmentId),
      enabled: false,
    })),
  });
  return null;
}

/**
 * Renders `cards` once the person's environments are read, with the lists
 * the bell has read of them already in the cache.
 */
function renderAfterEnvironmentsRead(
  harness: TeamPageHarness,
  cards: ReactNode,
  listsReadByBell: Readonly<Record<string, readonly ListedSkill[]>>,
): void {
  for (const [environmentId, skills] of Object.entries(listsReadByBell)) {
    harness.queryClient.setQueryData(
      skillStoreQueryKeys.list(SIGNED_IN_USER, environmentId),
      skillListSchema.parse({ newSkillsMode: "self_evolving", skills }),
    );
  }
  render(
    <harness.Wrapper>
      <BellKeepingLists environmentIds={Object.keys(listsReadByBell)} />
      <AfterEnvironmentsRead>{cards}</AfterEnvironmentsRead>
    </harness.Wrapper>,
  );
}

/** The environments the store's list was asked for, in the order the calls were sent. */
function environmentsListed(shell: SkillStoreShell): string[] {
  return shell.callsTo("list").flatMap(({ body }) => {
    const { caller } = body;
    return typeof caller === "object" &&
      caller !== null &&
      "environmentId" in caller &&
      typeof caller.environmentId === "string"
      ? [caller.environmentId]
      : [];
  });
}

/** A copy in use that the list names `name`, whatever the stamp says. */
function inUseNamed(
  skillId: string,
  name: string,
): NonNullable<ListedSkill["inUse"]> {
  return {
    version: `${skillId}-v1`,
    name,
    description: null,
    places: [WHOLE_ENVIRONMENT],
    changedAt: 1_000,
  };
}

function region(label: string): HTMLElement {
  return screen.getByRole("region", { name: label });
}

async function settled(harness: TeamPageHarness): Promise<void> {
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
}

/** What the last press on a card asked the Skills page of `environmentId` to open. */
function expectAsked(
  environmentId: string,
  skillId: string,
  opens: { readonly kind: string; readonly version?: string },
): void {
  expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
    section: "skills",
    review: { environmentId, skillId, opens },
  });
}

describe("the card of a skill an agent changed", () => {
  it("draws only what the change did from the stamp before the store answers: the name, the badge and a plain Skill kind line with no Review, and a delete made at once as Removed", async () => {
    const shell = new SkillStoreShell();
    const releaseList = shell.hold("list");
    releases.push(releaseList);
    mountCards(
      shell,
      <>
        {card(
          "created",
          change({ skillId: "created-skill", operation: "create" }),
        )}
        {card(
          "updated",
          change({ skillId: "updated-skill", operation: "update" }),
        )}
        {card(
          "deleted",
          change({ skillId: "deleted-skill", operation: "delete" }),
        )}
        {card(
          "waiting",
          change({
            skillId: "waiting-skill",
            operation: "update",
            version: "w1",
            waiting: true,
          }),
        )}
      </>,
    );

    const badges = [
      ["created", "created-skill", "Created"],
      ["updated", "updated-skill", "Updated"],
      ["deleted", "deleted-skill", "Removed"],
      ["waiting", "waiting-skill", "Updated"],
    ] as const;
    for (const [label, name, badge] of badges) {
      expect(within(region(label)).getByText(name)).toBeTruthy();
      expect(within(region(label)).getByText(badge)).toBeTruthy();
    }
    for (const label of ["created", "updated", "waiting"]) {
      expect(within(region(label)).getByText("Skill")).toBeTruthy();
    }
    expect(within(region("deleted")).getByText("Skill · Removed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /undo|revert/i })).toBeNull();

    // Even once the cards' own list read is out, the stamp claims nothing of a
    // wait: no Review, and no waiting kind line, until the store answers.
    await waitFor(() => expect(shell.callsTo("list")).not.toHaveLength(0));
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    expect(screen.queryByText(/Waiting for approval/)).toBeNull();

    shell.skills = [
      listedSkill({ skillId: "created-skill" }),
      listedSkill({ skillId: "updated-skill" }),
      listedSkill({ skillId: "deleted-skill" }),
      listedSkill({
        skillId: "waiting-skill",
        waiting: [waitingChange({ version: "w1" })],
      }),
    ];
    releaseList();
    expect(
      await within(region("waiting")).findByText(
        "Skill · Waiting for approval",
      ),
    ).toBeTruthy();
    expect(
      within(region("waiting")).getByRole("button", { name: "Review" }),
    ).toBeTruthy();
    expect(within(region("deleted")).getByText("Skill · Removed")).toBeTruthy();
  });

  it("says a change still waiting is waiting, and offers Review to a reviewer only", async () => {
    const shell = new SkillStoreShell();
    const proposal = (version: string) => waitingChange({ version });
    shell.skills = [
      listedSkill({
        skillId: "admin-skill",
        reviewer: true,
        waiting: [proposal("w1")],
      }),
      listedSkill({
        skillId: "member-skill",
        reviewer: false,
        waiting: [proposal("w1")],
      }),
    ];
    mountCards(
      shell,
      <>
        {card(
          "admin",
          change({ skillId: "admin-skill", version: "w1", waiting: true }),
        )}
        {card(
          "member",
          change({ skillId: "member-skill", version: "w1", waiting: true }),
        )}
      </>,
    );

    // The list answered once a reviewer's Review shows; the member's card
    // reads the same answer.
    await within(region("admin")).findByRole("button", { name: "Review" });
    for (const label of ["admin", "member"]) {
      expect(
        within(region(label)).getByText("Skill · Waiting for approval"),
      ).toBeTruthy();
    }
    expect(
      within(region("member")).queryByRole("button", { name: "Review" }),
    ).toBeNull();
  });

  it("shows no operation badge on a waiting card once the store has answered, and draws its Review as the quiet outline button", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "admin-skill",
        reviewer: true,
        waiting: [waitingChange({ version: "w1" })],
      }),
      listedSkill({
        skillId: "member-skill",
        reviewer: false,
        waiting: [waitingChange({ version: "w1" })],
      }),
    ];
    mountCards(
      shell,
      <>
        {card(
          "admin",
          change({ skillId: "admin-skill", version: "w1", waiting: true }),
        )}
        {card(
          "member",
          change({ skillId: "member-skill", version: "w1", waiting: true }),
        )}
      </>,
    );

    const review = await within(region("admin")).findByRole("button", {
      name: "Review",
    });

    expect(review.getAttribute("data-variant")).toBe("outline");
    for (const label of ["admin", "member"]) {
      expect(
        within(region(label)).getByText("Skill · Waiting for approval"),
      ).toBeTruthy();
      expect(within(region(label)).queryByText("Updated")).toBeNull();
    }
  });

  it("opens the review of its change from a waiting card's name, a member's card too", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "admin-skill",
        reviewer: true,
        waiting: [waitingChange({ version: "w1" })],
      }),
      listedSkill({
        skillId: "member-skill",
        reviewer: false,
        waiting: [waitingChange({ version: "w2" })],
      }),
    ];
    mountCards(
      shell,
      <>
        {card(
          "admin",
          change({ skillId: "admin-skill", version: "w1", waiting: true }),
        )}
        {card(
          "member",
          change({ skillId: "member-skill", version: "w2", waiting: true }),
        )}
      </>,
    );
    await within(region("admin")).findByRole("button", { name: "Review" });

    await user.click(screen.getByRole("button", { name: "Open admin-skill" }));
    expectAsked(TEAM_ENVIRONMENT, "admin-skill", {
      kind: "review",
      version: "w1",
    });

    await user.click(screen.getByRole("button", { name: "Open member-skill" }));
    expectAsked(TEAM_ENVIRONMENT, "member-skill", {
      kind: "review",
      version: "w2",
    });
  });

  it("opens nothing from the card of a change that waited until the reads that say where it stands have answered", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "waits-skill",
        waiting: [waitingChange({ version: "w1" })],
      }),
      listedSkill({ skillId: "decided-skill" }),
    ];
    shell.histories.set("decided-skill", [
      historyVersion({ version: "d1", decided: "accepted" }),
    ]);
    const releaseList = shell.hold("list");
    const releaseHistory = shell.hold("history");
    releases.push(releaseList, releaseHistory);
    mountCards(
      shell,
      <>
        {card(
          "waits",
          change({ skillId: "waits-skill", version: "w1", waiting: true }),
        )}
        {card(
          "decided",
          change({ skillId: "decided-skill", version: "d1", waiting: true }),
        )}
      </>,
    );
    await waitFor(() => expect(shell.callsTo("list")).not.toHaveLength(0));

    // Nothing says yet where either change stands, so neither card opens.
    expect(screen.queryAllByRole("button", { name: /^Open / })).toEqual([]);

    // The list says the first still waits. The second was decided, and how is History's to say.
    releaseList();
    await user.click(
      await within(region("waits")).findByRole("button", {
        name: "Open waits-skill",
      }),
    );
    expectAsked(TEAM_ENVIRONMENT, "waits-skill", {
      kind: "review",
      version: "w1",
    });
    await waitFor(() => expect(shell.callsTo("history")).not.toHaveLength(0));
    expect(
      within(region("decided")).queryByRole("button", { name: /^Open / }),
    ).toBeNull();

    releaseHistory();
    await user.click(
      await within(region("decided")).findByRole("button", {
        name: "Open decided-skill",
      }),
    );
    expectAsked(TEAM_ENVIRONMENT, "decided-skill", {
      kind: "history",
      version: "d1",
    });
  });

  it.each([
    {
      what: "the list's read fails",
      route: "list",
      failure: NO_ANSWER,
    },
    {
      what: "the store refuses the list",
      route: "list",
      failure: REFUSED,
    },
    {
      what: "History's read fails once the change is decided",
      route: "history",
      failure: NO_ANSWER,
    },
  ] as const)(
    "opens nothing from the card of a change that waited when $what",
    async ({ route, failure }) => {
      const shell = new SkillStoreShell();
      // The list does not hold the change waiting, so it was decided.
      shell.skills = [listedSkill({ skillId: "waited-skill" })];
      shell.failing.set(route, failure);
      const harness = mountCards(
        shell,
        card(
          "waited",
          change({ skillId: "waited-skill", version: "w1", waiting: true }),
        ),
      );
      await waitFor(() => expect(shell.callsTo(route)).not.toHaveLength(0));
      await settled(harness);

      expect(within(region("waited")).queryByRole("button")).toBeNull();
    },
  );

  it("reads a change whose wait ended from its own History entry: Declined only when it was declined", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({ skillId: "accepted-skill" }),
      listedSkill({ skillId: "declined-skill" }),
      listedSkill({ skillId: "replaced-skill" }),
    ];
    shell.histories.set("accepted-skill", [
      historyVersion({ version: "a1", decided: "accepted" }),
    ]);
    // Another change to the skill was the one taken; this one was settled on something else.
    shell.histories.set("declined-skill", [
      historyVersion({ version: "d1", decided: "declined" }),
      historyVersion({ version: "d2", decided: "accepted" }),
    ]);
    // This one's wait ended another way, and a sibling's decline is not its own.
    shell.histories.set("replaced-skill", [
      historyVersion({ version: "r1" }),
      historyVersion({ version: "r2", decided: "declined" }),
    ]);
    const harness = mountCards(
      shell,
      <>
        {card(
          "accepted",
          change({ skillId: "accepted-skill", version: "a1", waiting: true }),
        )}
        {card(
          "declined",
          change({ skillId: "declined-skill", version: "d1", waiting: true }),
        )}
        {card(
          "replaced",
          change({ skillId: "replaced-skill", version: "r1", waiting: true }),
        )}
      </>,
    );

    expect(await screen.findByText("Skill · Declined")).toBeTruthy();
    await settled(harness);

    expect(
      within(region("declined")).getByText("Skill · Declined"),
    ).toBeTruthy();
    for (const label of ["accepted", "replaced"]) {
      expect(within(region(label)).getByText("Skill")).toBeTruthy();
    }
    expect(screen.getAllByText(/Declined/)).toHaveLength(1);
  });

  it("shows no operation badge on a declined change's card, which never took effect, while the card of an accepted one keeps it", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({ skillId: "accepted-skill" }),
      listedSkill({ skillId: "declined-skill" }),
    ];
    shell.histories.set("accepted-skill", [
      historyVersion({ version: "a1", decided: "accepted" }),
    ]);
    shell.histories.set("declined-skill", [
      historyVersion({ version: "d1", decided: "declined" }),
    ]);
    const harness = mountCards(
      shell,
      <>
        {card(
          "accepted",
          change({ skillId: "accepted-skill", version: "a1", waiting: true }),
        )}
        {card(
          "declined",
          change({ skillId: "declined-skill", version: "d1", waiting: true }),
        )}
      </>,
    );

    await within(region("declined")).findByText("Skill · Declined");
    await settled(harness);

    expect(within(region("declined")).queryByText("Updated")).toBeNull();
    expect(within(region("accepted")).getByText("Updated")).toBeTruthy();
  });

  it("shows a name changed in the store, not the name it was stamped with", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "renamed-skill",
        inUse: inUseNamed("renamed-skill", "new-name"),
      }),
    ];
    mountCards(
      shell,
      card("renamed", change({ skillId: "renamed-skill", name: "old-name" })),
    );

    expect(
      await screen.findByRole("button", { name: "Open new-name" }),
    ).toBeTruthy();
    expect(within(region("renamed")).queryByText("old-name")).toBeNull();
  });

  it("reads a skill the list no longer holds as the stamp does, and still asks History for its change, which the page decides", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "kept-skill" })];
    const harness = mountCards(
      shell,
      <>
        {card("kept", change({ skillId: "kept-skill" }))}
        {card("absent", change({ skillId: "absent-skill" }))}
      </>,
    );

    // Both cards go by the one answer, which does not hold the second skill.
    await screen.findByRole("button", { name: "Open kept-skill" });
    await settled(harness);
    expect(within(region("absent")).getByText("Skill")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Open absent-skill" }));
    expectAsked(TEAM_ENVIRONMENT, "absent-skill", {
      kind: "history",
      version: "absent-skill-v2",
    });
  });

  it("reads a change that waited from History alone when the fresh list no longer holds its skill: Declined with nothing to open, a delete that took effect as Removed, and a plain Skill when History has no entry", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "other-skill" })];
    shell.histories.set("declined-skill", [
      historyVersion({ version: "d1", decided: "declined", shared: false }),
    ]);
    shell.histories.set("removed-skill", [
      historyVersion({ version: "x1", decided: "accepted", shared: false }),
    ]);
    const harness = mountCards(
      shell,
      <>
        {card(
          "declined",
          change({ skillId: "declined-skill", version: "d1", waiting: true }),
        )}
        {card(
          "removed",
          change({
            skillId: "removed-skill",
            operation: "delete",
            version: "x1",
            waiting: true,
          }),
        )}
        {card(
          "silent",
          change({ skillId: "silent-skill", version: "s1", waiting: true }),
        )}
      </>,
    );

    // A declined change to a skill that is gone was never one to open.
    expect(
      await within(region("declined")).findByText("Skill · Declined"),
    ).toBeTruthy();
    expect(within(region("declined")).queryByRole("button")).toBeNull();

    expect(
      await within(region("removed")).findByText("Skill · Removed"),
    ).toBeTruthy();
    expect(
      tooltipTextNear(within(region("removed")).getByText("Removed")),
    ).toBe("Removed");
    await user.click(
      screen.getByRole("button", { name: "Open removed-skill" }),
    );
    expectAsked(TEAM_ENVIRONMENT, "removed-skill", {
      kind: "history",
      version: "x1",
    });

    // History answered with no entry of its version: nothing says more than the stamp.
    await settled(harness);
    expect(within(region("silent")).getByText("Skill")).toBeTruthy();
  });

  it("opens the review from a new skill that only waits, which has no copy in use to open", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "new-skill",
        inUse: null,
        shared: null,
        waiting: [waitingChange({ version: "w1", name: "new-skill" })],
      }),
    ];
    mountCards(
      shell,
      card(
        "new",
        change({
          skillId: "new-skill",
          operation: "create",
          version: "w1",
          waiting: true,
        }),
      ),
    );

    await within(region("new")).findByRole("button", { name: "Review" });
    await user.click(screen.getByRole("button", { name: "Open new-skill" }));
    expectAsked(TEAM_ENVIRONMENT, "new-skill", {
      kind: "review",
      version: "w1",
    });
  });

  it("keeps a delete that took effect as Removed though its skill is listed again, and asks History for the removal", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "restored-skill",
        inUse: inUseNamed("restored-skill", "restored-name"),
      }),
    ];
    mountCards(
      shell,
      card(
        "restored",
        change({ skillId: "restored-skill", operation: "delete" }),
      ),
    );

    // The listed name replaces the stamped one once the card goes by the list.
    const restored = await within(region("restored")).findByText(
      "restored-name",
    );
    expect(
      within(region("restored")).getByText("Skill · Removed"),
    ).toBeTruthy();
    expect(restored.className).not.toContain("line-through");
    expect(
      tooltipTextNear(within(region("restored")).getByText("Removed")),
    ).toBe("Removed");

    await user.click(
      screen.getByRole("button", { name: "Open restored-name" }),
    );
    expectAsked(TEAM_ENVIRONMENT, "restored-skill", {
      kind: "history",
      version: "restored-skill-v2",
    });
  });

  it("reads a delete that waited from History: Removed once it took effect, accepted or released by a setting change, though its skill is listed again; Declined when it was declined; a plain Skill with no entry; and what the first three ask", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    const kinds = ["accepted", "released", "declined", "unanswered"];
    shell.skills = kinds.map((kind) =>
      listedSkill({
        skillId: `${kind}-skill`,
        inUse: inUseNamed(`${kind}-skill`, `${kind}-name`),
      }),
    );
    // History's word on each version; the unanswered one has no entry.
    shell.histories.set("accepted-skill", [
      historyVersion({ version: "a1", decided: "accepted", shared: false }),
    ]);
    shell.histories.set("released-skill", [
      historyVersion({ version: "u1", decided: null, shared: true }),
    ]);
    shell.histories.set("declined-skill", [
      historyVersion({ version: "d1", decided: "declined", shared: false }),
    ]);
    const waitingDelete = (kind: string, version: string) =>
      card(
        kind,
        change({
          skillId: `${kind}-skill`,
          operation: "delete",
          version,
          waiting: true,
        }),
      );
    const harness = mountCards(
      shell,
      <>
        {waitingDelete("accepted", "a1")}
        {waitingDelete("released", "u1")}
        {waitingDelete("declined", "d1")}
        {waitingDelete("unanswered", "n1")}
      </>,
    );

    for (const kind of ["accepted", "released"]) {
      expect(
        await within(region(kind)).findByText("Skill · Removed"),
      ).toBeTruthy();
    }
    expect(
      await within(region("declined")).findByText("Skill · Declined"),
    ).toBeTruthy();
    // History answered with no entry for this version: nothing says it took effect.
    await settled(harness);
    expect(within(region("unanswered")).getByText("Skill")).toBeTruthy();

    // A removal is asked in History; a declined change, the skill it left.
    const asks = [
      ["accepted", { kind: "history", version: "a1" }],
      ["released", { kind: "history", version: "u1" }],
      ["declined", { kind: "skill" }],
    ] as const;
    for (const [kind, opens] of asks) {
      await user.click(
        screen.getByRole("button", { name: `Open ${kind}-name` }),
      );
      expectAsked(TEAM_ENVIRONMENT, `${kind}-skill`, opens);
    }
  });

  it("reads another person's change from the viewer's own environment whose cached list holds the skill: an admin sees it wait, and Review and the name open that team's configuration", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "shared-skill",
        reviewer: true,
        waiting: [waitingChange({ version: "w3" })],
      }),
    ];
    const releaseOwnRead = shell.hold("list");
    releases.push(releaseOwnRead);
    const harness = prepareHarness(shell);
    renderAfterEnvironmentsRead(
      harness,
      card(
        "shared",
        change({
          skillId: "shared-skill",
          environmentId: OTHER_PERSONS_ENVIRONMENT,
          version: "w3",
          waiting: true,
        }),
      ),
      // The bell has read both lists; only the team's holds the skill.
      {
        [TEAM_ENVIRONMENT]: shell.skills,
        [PERSONAL_ENVIRONMENT]: [listedSkill({ skillId: "other-skill" })],
      },
    );

    // Until the team's list answers the viewer, the card claims nothing about where the change stands.
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(1));
    expect(within(region("shared")).getByText("Skill")).toBeTruthy();
    expect(
      within(region("shared")).queryByRole("button", { name: "Review" }),
    ).toBeNull();

    releaseOwnRead();
    const review = await screen.findByRole("button", { name: "Review" });
    expect(
      within(region("shared")).getByText("Skill · Waiting for approval"),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Open shared-skill" }));
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ENVIRONMENT,
    });
    expectAsked(TEAM_ENVIRONMENT, "shared-skill", {
      kind: "review",
      version: "w3",
    });

    // Review asks the same review: a second press, not the first one left standing.
    const nameAsked = useSettingsOpenIntentStore.getState().lastId;
    await user.click(review);
    expect(useSettingsOpenIntentStore.getState().lastId).toBe(nameAsked + 1);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ENVIRONMENT,
    });
    expectAsked(TEAM_ENVIRONMENT, "shared-skill", {
      kind: "review",
      version: "w3",
    });

    // The cached lists were looked at, never read: the one read is the card's own, of the team's.
    await settled(harness);
    expect(new Set(environmentsListed(shell))).toEqual(
      new Set([TEAM_ENVIRONMENT]),
    );
  });

  it("claims nothing about where another person's change stands to a member of the team whose cached list holds the skill, whatever the list or History say: kind line Skill, no Review, and the name opens the skill in that team's configuration", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    // What the card would claim for a reviewer: one change waits, another was declined.
    shell.skills = [
      listedSkill({
        skillId: "waits-skill",
        reviewer: false,
        inUse: inUseNamed("waits-skill", "waits-name"),
        waiting: [waitingChange({ version: "w3" })],
      }),
      listedSkill({
        skillId: "declined-skill",
        reviewer: false,
        inUse: inUseNamed("declined-skill", "declined-name"),
        waiting: [],
      }),
    ];
    shell.histories.set("declined-skill", [
      historyVersion({ version: "d1", decided: "declined", shared: false }),
    ]);
    const harness = prepareHarness(shell);
    renderAfterEnvironmentsRead(
      harness,
      <>
        {card(
          "waits",
          change({
            skillId: "waits-skill",
            environmentId: OTHER_PERSONS_ENVIRONMENT,
            version: "w3",
            waiting: true,
          }),
        )}
        {card(
          "declined",
          change({
            skillId: "declined-skill",
            environmentId: OTHER_PERSONS_ENVIRONMENT,
            version: "d1",
            waiting: true,
          }),
        )}
      </>,
      { [TEAM_ENVIRONMENT]: shell.skills },
    );

    // The listed names replace the stamped ones once the cards go by the team's answer.
    await user.click(
      await screen.findByRole("button", { name: "Open declined-name" }),
    );
    expectAsked(TEAM_ENVIRONMENT, "declined-skill", { kind: "skill" });
    await user.click(
      await screen.findByRole("button", { name: "Open waits-name" }),
    );
    await settled(harness);

    for (const label of ["waits", "declined"]) {
      expect(within(region(label)).getByText("Skill")).toBeTruthy();
      expect(
        within(region(label)).queryByText(/Waiting for approval|Declined/),
      ).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ENVIRONMENT,
    });
    // Where it stands is not theirs to know, so the card opens the skill as its row would.
    expectAsked(TEAM_ENVIRONMENT, "waits-skill", { kind: "skill" });
  });

  it("reads another person's change from Personal when only Personal's cached list holds the skill, and opens it as Personal", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "own-skill" })];
    const harness = prepareHarness(shell);
    renderAfterEnvironmentsRead(
      harness,
      card(
        "own",
        change({
          skillId: "own-skill",
          environmentId: OTHER_PERSONS_ENVIRONMENT,
        }),
      ),
      {
        [TEAM_ENVIRONMENT]: [listedSkill({ skillId: "other-skill" })],
        [PERSONAL_ENVIRONMENT]: shell.skills,
      },
    );

    await user.click(
      await screen.findByRole("button", { name: "Open own-skill" }),
    );

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expectAsked(PERSONAL_ENVIRONMENT, "own-skill", {
      kind: "history",
      version: "own-skill-v2",
    });
    await settled(harness);
    expect(new Set(environmentsListed(shell))).toEqual(
      new Set([PERSONAL_ENVIRONMENT]),
    );
  });

  it("claims nothing about where another person's change stands, offers nothing to open and sends no read when none of the viewer's cached lists holds the skill, though a delete made at once still reads as Removed", async () => {
    const shell = new SkillStoreShell();
    // The store would answer for the skill, were it asked; it must not be.
    shell.skills = [
      listedSkill({
        skillId: "unlisted-skill",
        reviewer: true,
        waiting: [waitingChange({ version: "w3" })],
      }),
    ];
    const harness = prepareHarness(shell);
    const withoutIt = [listedSkill({ skillId: "other-skill" })];
    renderAfterEnvironmentsRead(
      harness,
      <>
        {card(
          "unlisted",
          change({
            skillId: "unlisted-skill",
            environmentId: OTHER_PERSONS_ENVIRONMENT,
            version: "w3",
            waiting: true,
            name: "stamped-name",
          }),
        )}
        {card(
          "removed",
          change({
            skillId: "removed-skill",
            environmentId: OTHER_PERSONS_ENVIRONMENT,
            operation: "delete",
            name: "removed-name",
          }),
        )}
      </>,
      { [TEAM_ENVIRONMENT]: withoutIt, [PERSONAL_ENVIRONMENT]: withoutIt },
    );

    await screen.findByText("stamped-name");
    await settled(harness);

    expect(within(region("unlisted")).getByText("Skill")).toBeTruthy();
    expect(within(region("unlisted")).queryByRole("button")).toBeNull();
    expect(within(region("removed")).getByText("Skill · Removed")).toBeTruthy();
    expect(
      tooltipTextNear(within(region("removed")).getByText("Removed")),
    ).toBe("Removed");
    expect(within(region("removed")).queryByRole("button")).toBeNull();
    expect(shell.callsTo("list")).toEqual([]);
  });

  it("goes by a list read sent after the card was shown: a read already on its way, answering without the skill, leaves the card at its stamp until the card's own read answers", async () => {
    const shell = new SkillStoreShell();
    const releaseReadOnItsWay = shell.hold("list");
    const harness = prepareHarness(shell);
    // The bell's read of the team's list, out when the card first shows.
    void harness.queryClient.prefetchQuery(
      skillListQueryOptions(harness.auth, SIGNED_IN_USER, TEAM_ENVIRONMENT),
    );
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(1));
    renderAfterEnvironmentsRead(
      harness,
      card("new", change({ skillId: "new-skill", name: "stamped-name" })),
      {},
    );
    await screen.findByText("stamped-name");
    // The card's own read joined the one on its way.
    expect(shell.callsTo("list")).toHaveLength(1);

    // That read was sent before the skill existed, so it answers without it.
    shell.skills = [listedSkill({ skillId: "other-skill" })];
    releaseReadOnItsWay();
    const releaseOwnRead = shell.hold("list");
    releases.push(releaseOwnRead);
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(2));

    // The answer that landed is not the card's own: it still reads the stamp.
    expect(within(region("new")).getByText("stamped-name")).toBeTruthy();

    shell.skills = [
      listedSkill({
        skillId: "new-skill",
        inUse: inUseNamed("new-skill", "listed-name"),
      }),
    ];
    releaseOwnRead();
    expect(
      await screen.findByRole("button", { name: "Open listed-name" }),
    ).toBeTruthy();
    expect(within(region("new")).queryByText("stamped-name")).toBeNull();
  });

  it("goes by the first answer to the read its own mount sent when none was on its way, not by a list cached before it", async () => {
    const shell = new SkillStoreShell();
    // The store no longer lists the skill, and History says its change was declined.
    shell.skills = [];
    shell.histories.set("lost-skill", [
      historyVersion({ version: "w1", decided: "declined", shared: false }),
    ]);
    const releaseOwnRead = shell.hold("list");
    releases.push(releaseOwnRead);
    const harness = prepareHarness(shell);
    renderAfterEnvironmentsRead(
      harness,
      card(
        "lost",
        change({
          skillId: "lost-skill",
          name: "stamped-name",
          version: "w1",
          waiting: true,
        }),
      ),
      // A list read earlier, which still holds the skill with nothing waiting on it.
      {
        [TEAM_ENVIRONMENT]: [
          listedSkill({
            skillId: "lost-skill",
            inUse: inUseNamed("lost-skill", "cached-name"),
          }),
        ],
      },
    );

    // Until the card's own read answers, the stamp stands in for the cached list.
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(1));
    expect(within(region("lost")).getByText("stamped-name")).toBeTruthy();
    expect(within(region("lost")).getByText("Skill")).toBeTruthy();
    expect(within(region("lost")).queryByText("cached-name")).toBeNull();

    // The answer without the skill ends the wait the cached list had still shown open.
    releaseOwnRead();
    expect(
      await within(region("lost")).findByText("Skill · Declined"),
    ).toBeTruthy();
    // Declined, and the skill it was for is gone: nothing to open.
    expect(within(region("lost")).queryByRole("button")).toBeNull();
    // Its first answer was enough: no second read was sent.
    await settled(harness);
    expect(shell.callsTo("list")).toHaveLength(1);
  });

  it("does not follow the app's own edit of the list while it waits for its own read, only that read's answer", async () => {
    const shell = new SkillStoreShell();
    const releaseOwnRead = shell.hold("list");
    releases.push(releaseOwnRead);
    const harness = prepareHarness(shell);
    renderAfterEnvironmentsRead(
      harness,
      card("new", change({ skillId: "new-skill", name: "stamped-name" })),
      {},
    );
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(1));

    // What a write's own settling does to the lists before any read shows it.
    act(() => {
      changeSkillListsLocally(harness.queryClient, SIGNED_IN_USER, () =>
        skillListSchema.parse({
          newSkillsMode: "self_evolving",
          skills: [
            listedSkill({
              skillId: "new-skill",
              inUse: inUseNamed("new-skill", "edited-name"),
            }),
          ],
        }),
      );
    });
    expect(
      harness.queryClient.getQueryData(
        skillStoreQueryKeys.list(SIGNED_IN_USER, TEAM_ENVIRONMENT),
      ),
    ).toMatchObject({ skills: [{ skillId: "new-skill" }] });
    expect(within(region("new")).getByText("stamped-name")).toBeTruthy();
    expect(within(region("new")).queryByText("edited-name")).toBeNull();

    shell.skills = [
      listedSkill({
        skillId: "new-skill",
        inUse: inUseNamed("new-skill", "listed-name"),
      }),
    ];
    releaseOwnRead();
    expect(
      await screen.findByRole("button", { name: "Open listed-name" }),
    ).toBeTruthy();
  });

  it("shares one read of the list between cards of the same environment shown while a read is on its way that answers without their skills: neither follows that answer, and both follow the one read sent after it", async () => {
    const shell = new SkillStoreShell();
    const releaseReadOnItsWay = shell.hold("list");
    const harness = prepareHarness(shell);
    void harness.queryClient.prefetchQuery(
      skillListQueryOptions(harness.auth, SIGNED_IN_USER, TEAM_ENVIRONMENT),
    );
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(1));
    renderAfterEnvironmentsRead(
      harness,
      <>
        {card("first", change({ skillId: "first-skill", name: "first-stamp" }))}
        {card(
          "second",
          change({ skillId: "second-skill", name: "second-stamp" }),
        )}
      </>,
      {},
    );
    await screen.findByText("first-stamp");
    await screen.findByText("second-stamp");

    // The read on its way answers without either skill.
    shell.skills = [listedSkill({ skillId: "other-skill" })];
    releaseReadOnItsWay();
    const releaseOwnRead = shell.hold("list");
    releases.push(releaseOwnRead);
    await waitFor(() => expect(shell.callsTo("list")).toHaveLength(2));
    for (const [label, stamp] of [
      ["first", "first-stamp"],
      ["second", "second-stamp"],
    ]) {
      expect(within(region(label)).getByText(stamp)).toBeTruthy();
    }

    shell.skills = [
      listedSkill({
        skillId: "first-skill",
        inUse: inUseNamed("first-skill", "first-listed"),
      }),
      listedSkill({
        skillId: "second-skill",
        inUse: inUseNamed("second-skill", "second-listed"),
      }),
    ];
    releaseOwnRead();
    await screen.findByRole("button", { name: "Open first-listed" });
    await screen.findByRole("button", { name: "Open second-listed" });
    // Two cards, one read sent after the answer they did not take: no card cancelled or repeated it.
    await settled(harness);
    expect(shell.callsTo("list")).toHaveLength(2);
  });

  it("opens the change in the skill's History on its environment's Skills page when the name is pressed, Personal's as Personal", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({ skillId: "team-skill" }),
      listedSkill({ skillId: "personal-skill" }),
    ];
    mountCards(
      shell,
      <>
        {card("team", change({ skillId: "team-skill" }))}
        {card(
          "personal",
          change({
            skillId: "personal-skill",
            environmentId: PERSONAL_ENVIRONMENT,
          }),
        )}
      </>,
    );

    await user.click(
      await screen.findByRole("button", { name: "Open team-skill" }),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ENVIRONMENT,
    });
    expectAsked(TEAM_ENVIRONMENT, "team-skill", {
      kind: "history",
      version: "team-skill-v2",
    });

    await user.click(
      screen.getByRole("button", { name: "Open personal-skill" }),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expectAsked(PERSONAL_ENVIRONMENT, "personal-skill", {
      kind: "history",
      version: "personal-skill-v2",
    });
  });

  it("opens the review of this change's version when Review is pressed", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        waiting: [waitingChange({ version: "w7" })],
      }),
    ];
    mountCards(
      shell,
      card("notes", change({ skillId: "notes", version: "w7", waiting: true })),
    );

    await user.click(await screen.findByRole("button", { name: "Review" }));

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ENVIRONMENT,
    });
    expectAsked(TEAM_ENVIRONMENT, "notes", { kind: "review", version: "w7" });
  });
});

describe("a card opens the change it stands for on the Skills page", () => {
  /**
   * `notes` was created by Scribe (n1), edited by a worker (n2) and edited
   * again (n3, in use): the cards below stand for n1 and n2, which are no
   * longer the newest.
   */
  function shellOfNotes(): SkillStoreShell {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        shared: "n3",
        inUse: { ...inUseNamed("notes", "notes"), version: "n3" },
      }),
    ];
    shell.histories.set("notes", [
      historyVersion({
        version: "n1",
        by: byBot("Scribe"),
        reason: "First draft",
        at: minutesAgo(5 * 60),
      }),
      historyVersion({
        version: "n2",
        by: byAgent({ name: "Reword steps" }),
        reason: "Tightened the steps",
        at: minutesAgo(3 * 60),
      }),
      historyVersion({
        version: "n3",
        by: byBot("Scribe"),
        reason: "Added examples",
        at: minutesAgo(60),
      }),
    ]);
    for (const version of ["n1", "n2", "n3"])
      shell.addVersion(version, { "SKILL.md": `${version} text\n` }, {});
    return shell;
  }

  async function openFromCard(
    user: UserEvent,
    label: string,
  ): Promise<HTMLElement> {
    // The page has opened on Personal, as it does before any pick: a card
    // pressed in the same instant would race that first pick.
    await screen.findByRole("table", { name: "Skills" });
    await user.click(
      await within(region(label)).findByRole("button", { name: /^Open / }),
    );
    return screen.findByRole("dialog", { name: "notes" });
  }

  /** The entry History has chosen, by what it says. */
  function chosenEntry(dialog: HTMLElement): string {
    const chosen = within(dialog)
      .getAllByRole("button", { pressed: true })
      .filter((button) => button.closest("li") !== null);
    expect(chosen).toHaveLength(1);
    return chosen[0].textContent;
  }

  it("opens the Created card on History with its first entry chosen and that version's change showing", async () => {
    const user = userEvent.setup();
    mountSkillsPageBesideChat(
      shellOfNotes(),
      "admin",
      card(
        "created",
        change({ skillId: "notes", operation: "create", version: "n1" }),
      ),
    );

    const dialog = await openFromCard(user, "created");

    expect(
      within(dialog)
        .getByRole("tab", { name: "History" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    await waitFor(() => expect(chosenEntry(dialog)).toContain("First draft"));
    expect(chosenEntry(dialog)).toContain("Created");
    await waitFor(() =>
      expect(diffLines()).toEqual({ removed: [], added: ["n1 text"] }),
    );
  });

  it("opens a worker's first edit, after a second edit was made, with that edit chosen and not the newest", async () => {
    const user = userEvent.setup();
    mountSkillsPageBesideChat(
      shellOfNotes(),
      "admin",
      card("edit", change({ skillId: "notes", version: "n2" })),
    );

    const dialog = await openFromCard(user, "edit");

    await waitFor(() =>
      expect(chosenEntry(dialog)).toContain("Tightened the steps"),
    );
    // The worker's save, under its bot's name.
    expect(chosenEntry(dialog)).toContain("Scribe");
    expect(chosenEntry(dialog)).not.toContain("Current");
    await waitFor(() =>
      expect(diffLines()).toEqual({ removed: ["n1 text"], added: ["n2 text"] }),
    );
  });

  describe("a card that waits for approval", () => {
    function shellWithWaiting(reviewer: boolean): SkillStoreShell {
      const shell = shellOfNotes();
      shell.skills = [
        listedSkill({
          skillId: "notes",
          shared: "n3",
          reviewer,
          inUse: { ...inUseNamed("notes", "notes"), version: "n3" },
          waiting: [waitingChange({ version: "w1", name: "notes" })],
        }),
      ];
      shell.addVersion("w1", { "SKILL.md": "proposed text\n" }, {});
      return shell;
    }

    const waitingCard = card(
      "waiting",
      change({ skillId: "notes", version: "w1", waiting: true }),
    );

    it("opens the review of its change for an admin, who can accept or decline it", async () => {
      const user = userEvent.setup();
      mountSkillsPageBesideChat(shellWithWaiting(true), "admin", waitingCard);
      // The store's word that it waits comes first: the stamp alone asks History.
      await within(region("waiting")).findByText(
        "Skill · Waiting for approval",
      );

      const review = await openFromCard(user, "waiting");

      expect(await within(review).findByText("Proposed")).toBeTruthy();
      expect(
        within(review).getByRole("button", { name: "Accept" }),
      ).toBeTruthy();
      expect(
        within(review).getByRole("button", { name: "Decline" }),
      ).toBeTruthy();
    });

    it("opens the same review for a member, without Accept or Decline", async () => {
      const user = userEvent.setup();
      mountSkillsPageBesideChat(shellWithWaiting(false), "editor", waitingCard);
      await within(region("waiting")).findByText(
        "Skill · Waiting for approval",
      );

      const review = await openFromCard(user, "waiting");

      expect(await within(review).findByText("Proposed")).toBeTruthy();
      expect(
        within(review).queryByRole("button", { name: "Accept" }),
      ).toBeNull();
      expect(
        within(review).queryByRole("button", { name: "Decline" }),
      ).toBeNull();
    });
  });

  describe("a card whose change was accepted", () => {
    /** n2 took the waiting change `w1`, which the card names, and the admin Dana approved it. */
    function shellAccepted(request: string | null): SkillStoreShell {
      const shell = shellOfNotes();
      shell.histories.set("notes", [
        historyVersion({
          version: "n1",
          by: byBot("Scribe"),
          reason: "First draft",
          at: minutesAgo(5 * 60),
        }),
        // The waiting change itself, which the settling took as it was.
        historyVersion({
          version: "w1",
          by: byBot("Scribe"),
          reason: "Tightened the steps.",
          at: minutesAgo(4 * 60),
          shared: false,
          decided: "accepted",
        }),
        historyVersion({
          version: "n2",
          by: byPerson("Dana"),
          reason: "Accepted",
          at: minutesAgo(3 * 60),
          settled: {
            took: "request",
            request,
            by: byBot("Scribe"),
            reason: "Tightened the steps.",
          },
        }),
        historyVersion({
          version: "n3",
          by: byBot("Scribe"),
          reason: "Added examples",
          at: minutesAgo(60),
        }),
      ]);
      return shell;
    }

    const acceptedCard = card(
      "accepted",
      change({ skillId: "notes", version: "w1", waiting: true }),
    );

    it("reads Skill and opens History on the accepted entry, marked Approved by the admin", async () => {
      const user = userEvent.setup();
      mountSkillsPageBesideChat(shellAccepted("w1"), "admin", acceptedCard);
      const accepted = region("accepted");
      await within(accepted).findByRole("button", { name: "Open notes" });

      const dialog = await openFromCard(user, "accepted");

      await waitFor(() =>
        expect(chosenEntry(dialog)).toContain("Tightened the steps."),
      );
      expect(chosenEntry(dialog)).toContain("Approved by Dana");
      expect(within(accepted).getByText("Skill")).toBeTruthy();
    });

    it("opens History on its newest entry when the server does not say which change an entry took", async () => {
      const user = userEvent.setup();
      mountSkillsPageBesideChat(shellAccepted(null), "admin", acceptedCard);

      const dialog = await openFromCard(user, "accepted");

      await waitFor(() =>
        expect(chosenEntry(dialog)).toContain("Added examples"),
      );
    });
  });

  it("opens a card's skill over the Skills tab, though the page was left on another", async () => {
    const user = userEvent.setup();
    mountSkillsPageBesideChat(
      shellOfNotes(),
      "admin",
      card("edit", change({ skillId: "notes", version: "n2" })),
    );
    await screen.findByRole("table", { name: "Skills" });
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });
    await user.click(await screen.findByRole("tab", { name: "Settings" }));

    await user.click(
      await within(region("edit")).findByRole("button", { name: /^Open / }),
    );
    await screen.findByRole("dialog", { name: "notes" });

    expect(
      screen
        .getByRole("tab", { name: "Skills", hidden: true })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("opens a declined change's card on the skill itself, not on its History", async () => {
    const user = userEvent.setup();
    const shell = shellOfNotes();
    shell.histories.set("notes", [
      ...(shell.histories.get("notes") ?? []),
      historyVersion({ version: "d1", decided: "declined", shared: false }),
    ]);
    mountSkillsPageBesideChat(
      shell,
      "admin",
      card(
        "declined",
        change({ skillId: "notes", version: "d1", waiting: true }),
      ),
    );
    expect(
      await within(region("declined")).findByText("Skill · Declined"),
    ).toBeTruthy();

    const dialog = await openFromCard(user, "declined");

    expect(
      within(dialog)
        .getByRole("tab", { name: "Skill" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      within(dialog)
        .getByRole("tab", { name: "History" })
        .getAttribute("aria-selected"),
    ).toBe("false");
  });

  describe("a card whose skill was removed since", () => {
    /** Dana removed `notes` (n4-gone) after n3, and it sits under Deleted. */
    function shellRemoved(): SkillStoreShell {
      const shell = shellOfNotes();
      shell.skills = [listedSkill({ skillId: "other-skill" })];
      shell.histories.set("notes", [
        ...(shell.histories.get("notes") ?? []),
        historyVersion({
          version: "n4-gone",
          by: byPerson("Dana"),
          reason: "Removed",
          gone: true,
          at: minutesAgo(30),
        }),
      ]);
      shell.deleted = [
        deletedSkill({
          skillId: "notes",
          deleted: {
            version: "n4-gone",
            by: byPerson("Dana"),
            at: minutesAgo(30),
          },
          restore: "n3",
        }),
      ];
      return shell;
    }

    it("reads Skill · Removed, and opens the removed skill's History with the removal chosen", async () => {
      const user = userEvent.setup();
      mountSkillsPageBesideChat(
        shellRemoved(),
        "admin",
        card(
          "removed",
          change({ skillId: "notes", operation: "delete", version: "n4-gone" }),
        ),
      );
      expect(
        within(region("removed")).getByText("Skill · Removed"),
      ).toBeTruthy();

      const dialog = await openFromCard(user, "removed");

      expect(
        await within(dialog).findByText(
          "Removed by Dana · 30m. Agents no longer use it.",
        ),
      ).toBeTruthy();
      await waitFor(() => expect(chosenEntry(dialog)).toContain("Removed"));
      expect(
        within(dialog).getByText(
          "Removed. Agents stopped using it, and it went under Deleted.",
        ),
      ).toBeTruthy();
    });

    it("opens a Created card of that skill on the removed skill, with its created entry chosen", async () => {
      const user = userEvent.setup();
      mountSkillsPageBesideChat(
        shellRemoved(),
        "admin",
        card(
          "created",
          change({ skillId: "notes", operation: "create", version: "n1" }),
        ),
      );

      const dialog = await openFromCard(user, "created");

      expect(
        await within(dialog).findByText(
          "Removed by Dana · 30m. Agents no longer use it.",
        ),
      ).toBeTruthy();
      await waitFor(() => expect(chosenEntry(dialog)).toContain("First draft"));
    });
  });
});

describe("the bot view's line of a skill an agent changed", () => {
  it("reads an applied change as Created skill and opens what the card's name opens", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "team-skill" })];
    mountCards(
      shell,
      line("team", change({ skillId: "team-skill", operation: "create" })),
    );

    const open = await screen.findByRole("button", {
      name: "Open team-skill",
    });
    expect(within(region("team")).getByText("Created skill")).toBeTruthy();
    expect(within(region("team")).getByText("team-skill")).toBeTruthy();
    expect(within(region("team")).queryByText("Skill")).toBeNull();

    await user.click(open);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ENVIRONMENT,
    });
    expectAsked(TEAM_ENVIRONMENT, "team-skill", {
      kind: "history",
      version: "team-skill-v2",
    });
  });

  it("says a change still waiting is proposed and opens its review from Review", async () => {
    const user = userEvent.setup();
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        reviewer: true,
        waiting: [waitingChange({ version: "w7" })],
      }),
    ];
    mountCards(
      shell,
      line("notes", change({ skillId: "notes", version: "w7", waiting: true })),
    );

    const review = await screen.findByRole("button", { name: "Review" });
    expect(
      within(region("notes")).getByText("Proposed a change to skill"),
    ).toBeTruthy();

    await user.click(review);
    expectAsked(TEAM_ENVIRONMENT, "notes", { kind: "review", version: "w7" });
  });
});
