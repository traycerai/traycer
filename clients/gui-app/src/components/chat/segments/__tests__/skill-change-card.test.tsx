import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { skillListSchema } from "@/lib/skill-store/skill-store-answers";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";

const TEAM_ENVIRONMENT = "env-a";
const PERSONAL_ENVIRONMENT = "env-personal";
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

function region(label: string): HTMLElement {
  return screen.getByRole("region", { name: label });
}

async function settled(harness: TeamPageHarness): Promise<void> {
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
}

describe("the card of a skill an agent changed", () => {
  it("draws the name, the kind line and the badge from the stamp before the store answers, with nothing to undo, and strikes a delete through", async () => {
    const shell = new SkillStoreShell();
    releases.push(shell.hold("list"));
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
      </>,
    );

    const badges = [
      ["created", "created-skill", "Created"],
      ["updated", "updated-skill", "Updated"],
      ["deleted", "deleted-skill", "Deleted"],
    ] as const;
    for (const [label, name, badge] of badges) {
      expect(within(region(label)).getByText(name)).toBeTruthy();
      expect(within(region(label)).getByText("Skill")).toBeTruthy();
      expect(within(region(label)).getByText(badge)).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: /undo|revert/i })).toBeNull();

    // Once the page can open skills, the two live ones can be opened; the
    // delete is struck through, says why, and has nothing to click.
    await screen.findByRole("button", { name: "Open created-skill" });
    expect(
      screen.getByRole("button", { name: "Open updated-skill" }),
    ).toBeTruthy();
    const deleted = within(region("deleted")).getByText("deleted-skill");
    expect(deleted.className).toContain("line-through");
    expect(tooltipTextNear(deleted)).toBe("This skill was deleted.");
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
        inUse: {
          version: "renamed-skill-v1",
          name: "new-name",
          description: null,
          places: [{ kind: "environment" }],
          changedAt: 1_000,
          usedInstead: null,
        },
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

  it("strikes a skill the list no longer holds through, with nothing to open, while a listed skill opens", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [listedSkill({ skillId: "kept-skill" })];
    mountCards(
      shell,
      <>
        {card("kept", change({ skillId: "kept-skill" }))}
        {card("absent", change({ skillId: "absent-skill" }))}
      </>,
    );

    // Until the list answers, a card that is not a delete reads as live.
    await screen.findByRole("button", { name: "Open kept-skill" });
    await waitFor(() =>
      expect(within(region("absent")).queryByRole("button")).toBeNull(),
    );

    const struck = within(region("absent")).getByText("absent-skill");
    expect(struck.className).toContain("line-through");
    expect(tooltipTextNear(struck)).toBe("This skill was deleted.");
    expect(
      screen.getByRole("button", { name: "Open kept-skill" }),
    ).toBeTruthy();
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

  it("offers nothing to open for an environment that is not one of the person's, though the store answers for it", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({ skillId: "team-skill" }),
      listedSkill({ skillId: "elsewhere-skill" }),
    ];
    mountCards(
      shell,
      <>
        {card("team", change({ skillId: "team-skill" }))}
        {card(
          "elsewhere",
          change({
            skillId: "elsewhere-skill",
            environmentId: "env-elsewhere",
            name: "stamped-name",
          }),
        )}
      </>,
    );

    // The environments are read once the team's card can open, and the
    // store's answer once the stamped name gives way to the listed one.
    await screen.findByRole("button", { name: "Open team-skill" });
    await within(region("elsewhere")).findByText("elsewhere-skill");
    expect(within(region("elsewhere")).queryByRole("button")).toBeNull();
  });

  it("shows the stamp alone while the list is read again if the cached list was read before the card was written, and trusts a cached list read after it", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({ skillId: "older-skill" }),
      listedSkill({ skillId: "newer-skill" }),
    ];
    releases.push(shell.hold("list"));
    const harness = prepareHarness(shell);
    // Neither cached list holds the card's skill, as one read before it was made would not.
    const cached = skillListSchema.parse({
      skills: [listedSkill({ skillId: "other-skill" })],
    });
    harness.queryClient.setQueryData(
      skillStoreQueryKeys.list(SIGNED_IN_USER, TEAM_ENVIRONMENT),
      cached,
      { updatedAt: WRITTEN_AT - 1_000 },
    );
    harness.queryClient.setQueryData(
      skillStoreQueryKeys.list(SIGNED_IN_USER, PERSONAL_ENVIRONMENT),
      cached,
      { updatedAt: WRITTEN_AT + 1_000 },
    );
    render(
      <harness.Wrapper>
        {card("older", change({ skillId: "older-skill", operation: "create" }))}
        {card(
          "newer",
          change({
            skillId: "newer-skill",
            operation: "create",
            environmentId: PERSONAL_ENVIRONMENT,
          }),
        )}
      </harness.Wrapper>,
    );

    expect(
      await screen.findByRole("button", { name: "Open older-skill" }),
    ).toBeTruthy();
    const newer = within(region("newer")).getByText("newer-skill");
    expect(newer.className).toContain("line-through");
    expect(within(region("newer")).queryByRole("button")).toBeNull();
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
