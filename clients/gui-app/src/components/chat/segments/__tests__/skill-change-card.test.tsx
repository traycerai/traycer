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
  byBot,
  historyVersion,
  listedSkill,
  signInAsPerson,
  SkillStoreShell,
  unmountSkillsPage,
  waitingChange,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";

const TEAM_ENVIRONMENT = "env-a";
const PERSONAL_ENVIRONMENT = "env-personal";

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
        startedAt={1}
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

function mountCards(shell: SkillStoreShell, cards: ReactNode): TeamPageHarness {
  const harness = mountTeamPage(poolSource("admin"), {
    "environment.list": () => ({ environments: [...ENVIRONMENTS] }),
  });
  signInAsPerson(harness, shell);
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

  it("reads a decided change from History: plain when this version was accepted, Declined otherwise", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({ skillId: "accepted-skill" }),
      listedSkill({ skillId: "declined-skill" }),
    ];
    const settledBy = (version: string) => ({
      took: "request" as const,
      version,
      by: byBot("Scribe"),
      reason: "Tightened the steps.",
    });
    shell.histories.set("accepted-skill", [
      historyVersion({ version: "a-live", settled: settledBy("a1") }),
    ]);
    // A different change to the same skill was the one accepted.
    shell.histories.set("declined-skill", [
      historyVersion({ version: "d-live", settled: settledBy("d9") }),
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

    expect(await screen.findByText("Skill · Declined")).toBeTruthy();
    await settled(harness);

    expect(
      within(region("declined")).getByText("Skill · Declined"),
    ).toBeTruthy();
    expect(within(region("accepted")).getByText("Skill")).toBeTruthy();
    expect(within(region("accepted")).queryByText(/Declined/)).toBeNull();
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
