import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQueries } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { ToolSegment } from "@/components/chat/segments/tool-segment";
import {
  mountTeamPage,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  historyVersion,
  listedSkill,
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
        sandbox={null}
        skillChange={skillChange}
        variant="card"
        headerFindUnitId={null}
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
      skillListSchema.parse({ skills }),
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
    usedInstead: null,
  };
}

function region(label: string): HTMLElement {
  return screen.getByRole("region", { name: label });
}

async function settled(harness: TeamPageHarness): Promise<void> {
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
}

describe("the card of a skill an agent changed", () => {
  it("draws only what the change did from the stamp before the store answers: the name and badge, a plain Skill kind line, nothing to open and no Review, and a delete made at once struck", async () => {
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
      ["deleted", "deleted-skill", "Deleted"],
      ["waiting", "waiting-skill", "Updated"],
    ] as const;
    for (const [label, name, badge] of badges) {
      expect(within(region(label)).getByText(name)).toBeTruthy();
      expect(within(region(label)).getByText("Skill")).toBeTruthy();
      expect(within(region(label)).getByText(badge)).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: /undo|revert/i })).toBeNull();

    // Even once the cards' own list read is out, with the change's environment
    // known, the stamp offers nothing to open and no Review until it answers.
    await waitFor(() => expect(shell.callsTo("list")).not.toHaveLength(0));
    expect(screen.queryAllByRole("button")).toEqual([]);
    const deleted = within(region("deleted")).getByText("deleted-skill");
    expect(deleted.className).toContain("line-through");
    expect(tooltipTextNear(deleted)).toBe("This skill was deleted.");

    // The answer lets the live ones open and the waiting one say so; the delete stays shut.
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
    await screen.findByRole("button", { name: "Open created-skill" });
    expect(
      screen.getByRole("button", { name: "Open updated-skill" }),
    ).toBeTruthy();
    expect(
      within(region("waiting")).getByText("Skill · Waiting for approval"),
    ).toBeTruthy();
    expect(
      within(region("waiting")).getByRole("button", { name: "Review" }),
    ).toBeTruthy();
    expect(within(region("deleted")).queryByRole("button")).toBeNull();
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

  it("does not strike a skill the list no longer holds, which may no longer apply there, and offers nothing to open for it, while a listed skill opens", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "kept-skill" })];
    mountCards(
      shell,
      <>
        {card("kept", change({ skillId: "kept-skill" }))}
        {card("absent", change({ skillId: "absent-skill" }))}
      </>,
    );

    // Both cards go by the one answer: the listed skill opens, the other has nothing to open.
    await screen.findByRole("button", { name: "Open kept-skill" });
    const absent = within(region("absent")).getByText("absent-skill");
    expect(absent.className).not.toContain("line-through");
    expect(within(region("absent")).getByText("Skill")).toBeTruthy();
    expect(within(region("absent")).queryByRole("button")).toBeNull();
  });

  it("reads a change that waited from History alone when the fresh list no longer holds its skill: Declined, a plain Skill with no entry, and a delete that took effect struck", async () => {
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

    expect(
      await within(region("declined")).findByText("Skill · Declined"),
    ).toBeTruthy();
    expect(
      within(region("declined")).getByText("declined-skill").className,
    ).not.toContain("line-through");

    await waitFor(() =>
      expect(
        within(region("removed")).getByText("removed-skill").className,
      ).toContain("line-through"),
    );
    expect(
      tooltipTextNear(within(region("removed")).getByText("removed-skill")),
    ).toBe("This skill was deleted.");

    // History answered with no entry of its version: nothing says more than the stamp.
    await settled(harness);
    expect(within(region("silent")).getByText("Skill")).toBeTruthy();
    expect(
      within(region("silent")).getByText("silent-skill").className,
    ).not.toContain("line-through");
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("offers no name to open for a new skill that only waits, though a reviewer still gets Review, and opens a built-in with nothing in use", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "new-skill",
        inUse: null,
        shared: null,
        waiting: [waitingChange({ version: "w1", name: "new-skill" })],
      }),
      listedSkill({
        skillId: "shipped-skill",
        builtIn: { name: "traycer-review", settled: "app-v0" },
        inUse: null,
        shared: "app-v0",
        waiting: [],
      }),
    ];
    mountCards(
      shell,
      <>
        {card(
          "new",
          change({
            skillId: "new-skill",
            operation: "create",
            version: "w1",
            waiting: true,
          }),
        )}
        {card(
          "shipped",
          change({ skillId: "shipped-skill", name: "traycer-review" }),
        )}
      </>,
    );

    await within(region("new")).findByRole("button", { name: "Review" });
    expect(
      await screen.findByRole("button", { name: "Open traycer-review" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open new-skill" })).toBeNull();
  });

  it("keeps a delete that took effect struck through and unopenable though its skill is listed again", async () => {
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
    expect(restored.className).toContain("line-through");
    expect(tooltipTextNear(restored)).toBe("This skill was deleted.");
    expect(within(region("restored")).queryByRole("button")).toBeNull();
  });

  it("reads a delete that waited from History: struck once it took effect, accepted or made live by an unfreeze, though its skill is listed again; Declined and not struck when it was declined; and none of them opens", async () => {
    const shell = new SkillStoreShell();
    const kinds = ["accepted", "unfrozen", "declined", "unanswered"];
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
    shell.histories.set("unfrozen-skill", [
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
        {waitingDelete("unfrozen", "u1")}
        {waitingDelete("declined", "d1")}
        {waitingDelete("unanswered", "n1")}
      </>,
    );

    for (const kind of ["accepted", "unfrozen"]) {
      await waitFor(() =>
        expect(
          within(region(kind)).getByText(`${kind}-name`).className,
        ).toContain("line-through"),
      );
      expect(
        tooltipTextNear(within(region(kind)).getByText(`${kind}-name`)),
      ).toBe("This skill was deleted.");
      expect(within(region(kind)).queryByRole("button")).toBeNull();
    }

    expect(
      await within(region("declined")).findByText("Skill · Declined"),
    ).toBeTruthy();
    expect(
      within(region("declined")).getByText("declined-name").className,
    ).not.toContain("line-through");

    // History answered with no entry for this version: nothing says it took effect.
    await settled(harness);
    expect(within(region("unanswered")).getByText("Skill")).toBeTruthy();
    expect(
      within(region("unanswered")).getByText("unanswered-name").className,
    ).not.toContain("line-through");
    // A Deleted card never opens, whatever the list or History say.
    expect(screen.queryAllByRole("button")).toEqual([]);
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
    expect(within(region("shared")).queryByRole("button")).toBeNull();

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
    expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
      section: "skills",
      review: {
        environmentId: TEAM_ENVIRONMENT,
        skillId: "shared-skill",
        version: null,
      },
    });

    await user.click(review);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ENVIRONMENT,
    });
    expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
      section: "skills",
      review: {
        environmentId: TEAM_ENVIRONMENT,
        skillId: "shared-skill",
        version: "w3",
      },
    });

    // The cached lists were looked at, never read: the one read is the card's own, of the team's.
    await settled(harness);
    expect(new Set(environmentsListed(shell))).toEqual(
      new Set([TEAM_ENVIRONMENT]),
    );
  });

  it("claims nothing about where another person's change stands to a member of the team whose cached list holds the skill, whatever the list or History say: kind line Skill, no Review, and the name opens that team's configuration", async () => {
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
    await screen.findByRole("button", { name: "Open declined-name" });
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
    expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
      section: "skills",
      review: {
        environmentId: TEAM_ENVIRONMENT,
        skillId: "waits-skill",
        version: null,
      },
    });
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
    expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
      section: "skills",
      review: {
        environmentId: PERSONAL_ENVIRONMENT,
        skillId: "own-skill",
        version: null,
      },
    });
    await settled(harness);
    expect(new Set(environmentsListed(shell))).toEqual(
      new Set([PERSONAL_ENVIRONMENT]),
    );
  });

  it("claims nothing about where another person's change stands, offers nothing to open and sends no read when none of the viewer's cached lists holds the skill, though a delete made at once stays struck", async () => {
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

    const stamped = await screen.findByText("stamped-name");
    await settled(harness);

    expect(within(region("unlisted")).getByText("Skill")).toBeTruthy();
    expect(stamped.className).not.toContain("line-through");
    expect(within(region("unlisted")).queryByRole("button")).toBeNull();
    const removed = within(region("removed")).getByText("removed-name");
    expect(removed.className).toContain("line-through");
    expect(tooltipTextNear(removed)).toBe("This skill was deleted.");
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

    // The answer that landed does not strike the card: it is still the stamp's.
    expect(
      within(region("new")).getByText("stamped-name").className,
    ).not.toContain("line-through");
    expect(within(region("new")).queryByRole("button")).toBeNull();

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
    expect(within(region("lost")).queryByRole("button")).toBeNull();

    // The answer without the skill ends the wait the cached list had still shown open.
    releaseOwnRead();
    expect(
      await within(region("lost")).findByText("Skill · Declined"),
    ).toBeTruthy();
    expect(
      within(region("lost")).getByText("stamped-name").className,
    ).not.toContain("line-through");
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
    expect(within(region("new")).queryByRole("button")).toBeNull();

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
      expect(within(region(label)).getByText(stamp).className).not.toContain(
        "line-through",
      );
      expect(within(region(label)).queryByRole("button")).toBeNull();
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

  it("opens the skill on its environment's Skills page when the name is pressed, Personal's as Personal", async () => {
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
    expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
      section: "skills",
      review: {
        environmentId: TEAM_ENVIRONMENT,
        skillId: "team-skill",
        version: null,
      },
    });

    await user.click(
      screen.getByRole("button", { name: "Open personal-skill" }),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
      section: "skills",
      review: {
        environmentId: PERSONAL_ENVIRONMENT,
        skillId: "personal-skill",
        version: null,
      },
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
    expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
      section: "skills",
      review: {
        environmentId: TEAM_ENVIRONMENT,
        skillId: "notes",
        version: "w7",
      },
    });
  });
});
