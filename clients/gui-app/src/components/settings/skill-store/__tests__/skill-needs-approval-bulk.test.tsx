import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  BY_TRAYCER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  byBot,
  byPerson,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  needsApprovalRowOf,
  queryNeedsApprovalRowButton,
  said,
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

afterEach(() => {
  unmountSkillsPage();
});

function newSkillProposal(
  skillId: string,
  version: string,
  description: string,
  at: number,
): ListedSkill {
  return listedSkill({
    skillId,
    shared: null,
    frozen: true,
    inUse: null,
    waiting: [
      waitingChange({
        version,
        name: skillId,
        description,
        places: [WHOLE_ENVIRONMENT],
        by: byBot("Scribe"),
        reason: "Added a reusable workflow.",
        at,
      }),
    ],
  });
}

function ordinaryChangeSkill(
  skillId: string,
  version: string,
  description: string,
  at: number,
): ListedSkill {
  return listedSkill({
    skillId,
    shared: `${skillId}-v1`,
    frozen: true,
    inUse: {
      version: `${skillId}-v1`,
      name: skillId,
      description,
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(120),
    },
    waiting: [
      waitingChange({
        version,
        name: skillId,
        by: byPerson("Dana"),
        reason: "Clarified the checklist.",
        at,
        changes: { text: true, places: false },
      }),
    ],
  });
}

function customizedBuiltInUpdate(
  skillId: string,
  name: string,
  version: string,
  at: number,
  owner: ListedSkill["owner"],
): ListedSkill {
  return listedSkill({
    skillId,
    owner,
    builtIn: { name, settled: `${skillId}-settled` },
    shared: `${skillId}-ours`,
    frozen: true,
    inUse: {
      version: `${skillId}-ours`,
      name,
      description: "Team customized built-in.",
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(180),
    },
    waiting: [
      waitingChange({
        version,
        name,
        by: BY_TRAYCER,
        reason: "",
        at,
      }),
    ],
  });
}

function competingBuiltInSkill(
  skillId: string,
  name: string,
  agentVersion: string,
  traycerVersion: string,
  agentAt: number,
  traycerAt: number,
  reviewer: boolean,
): ListedSkill {
  return listedSkill({
    skillId,
    reviewer,
    builtIn: { name, settled: `${skillId}-settled` },
    shared: `${skillId}-ours`,
    frozen: true,
    inUse: {
      version: `${skillId}-ours`,
      name,
      description: "Team review rules.",
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(180),
    },
    waiting: [
      waitingChange({
        version: agentVersion,
        name,
        by: byBot("Release bot"),
        reason: "Added release checks.",
        at: agentAt,
      }),
      waitingChange({
        version: traycerVersion,
        name,
        by: BY_TRAYCER,
        reason: "",
        at: traycerAt,
      }),
    ],
  });
}

function competingOrdinarySkill(
  skillId: string,
  firstVersion: string,
  secondVersion: string,
  at: number,
): ListedSkill {
  return listedSkill({
    skillId,
    shared: `${skillId}-v1`,
    frozen: true,
    inUse: {
      version: `${skillId}-v1`,
      name: skillId,
      description: "Release notes rules.",
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(200),
    },
    waiting: [
      waitingChange({
        version: firstVersion,
        name: skillId,
        by: byBot("Scribe"),
        reason: "First edit.",
        at,
      }),
      waitingChange({
        version: secondVersion,
        name: skillId,
        by: byPerson("Dana"),
        reason: "Second edit.",
        at: at + 5 * 60_000,
      }),
    ],
  });
}

function shellWithSettlement(skills: readonly ListedSkill[]): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [...skills];
  for (const skill of skills) {
    if (skill.shared !== null) {
      shell.addVersion(
        skill.shared,
        { "SKILL.md": `Current text for ${skill.skillId}.\n` },
        { name: skill.inUse?.name ?? skill.skillId },
      );
    }
    for (const change of skill.waiting) {
      shell.addVersion(
        change.version,
        { "SKILL.md": `Proposed ${change.version} for ${skill.skillId}.\n` },
        { name: change.name, gone: change.gone },
      );
    }
  }
  shell.onWrite = (operation) => {
    const skillId = String(operation.skillId);
    shell.skills = shell.skills.map((skill) =>
      skill.skillId === skillId ? { ...skill, waiting: [] } : skill,
    );
    return answered({
      outcome: "live",
      skillId,
      version: `settled-${skillId}`,
    });
  };
  return shell;
}

async function tickSkill(
  user: UserEvent,
  strip: HTMLElement,
  skillName: string,
): Promise<void> {
  await user.click(
    within(strip).getByRole("checkbox", { name: `Select ${skillName}` }),
  );
}

describe("Needs approval rows and Variation A header", () => {
  it("renders one row per skill across all change kinds, Customized badge, description, reach, newest age, and row count", async () => {
    const removalSkill = listedSkill({
      skillId: "legacy-hook",
      shared: "legacy-v1",
      frozen: true,
      inUse: {
        version: "legacy-v1",
        name: "legacy-hook",
        description: "Retired hook steps.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(200),
      },
      waiting: [
        waitingChange({
          version: "legacy-gone",
          name: "legacy-hook",
          gone: true,
          by: byPerson("Dana"),
          at: minutesAgo(80),
        }),
      ],
    });
    const scopeSkill = listedSkill({
      skillId: "scope-only",
      shared: "scope-v1",
      frozen: true,
      inUse: {
        version: "scope-v1",
        name: "scope-only",
        description: "Runs only for a task.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(200),
      },
      waiting: [
        waitingChange({
          version: "scope-w1",
          name: "scope-only",
          by: byBot("Scribe"),
          at: minutesAgo(70),
          places: [{ kind: "factory", taskId: "task-1", name: "Checkout" }],
          changes: { text: false, places: true },
        }),
      ],
    });
    const updateSkill = listedSkill({
      skillId: "copy-bundled",
      builtIn: { name: "bundled", settled: "bundled-v0" },
      shared: "bundled-v0",
      frozen: true,
      inUse: null,
      waiting: [
        waitingChange({
          version: "bundled-v1",
          name: "bundled",
          description: "Fresh shipped rules.",
          by: BY_TRAYCER,
          at: minutesAgo(60),
        }),
      ],
    });
    const shell = shellWithSettlement([
      newSkillProposal(
        "deploy",
        "deploy-w1",
        "Ship releases safely.",
        minutesAgo(100),
      ),
      ordinaryChangeSkill(
        "triage",
        "triage-w1",
        "Sort incoming bugs.",
        minutesAgo(90),
      ),
      removalSkill,
      scopeSkill,
      updateSkill,
      competingBuiltInSkill(
        "copy-review",
        "traycer-review",
        "review-agent-w1",
        "review-traycer-w2",
        minutesAgo(25),
        minutesAgo(40),
        true,
      ),
    ]);
    mountSkillsPage(shell, "team", "admin");

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    // 6 skills waiting across 7 raw versions: badge counts rows, not raw versions.
    expect(
      within(strip).getByTestId("skills-needs-approval-count").textContent,
    ).toBe("6 waiting");
    expect(needsApprovalRowButtons(strip, false)).toHaveLength(6);

    const newRow = needsApprovalRowOf(strip, "deploy");
    expect(
      within(newRow).getByRole("checkbox", { name: "Select deploy" }),
    ).toBeTruthy();
    expect(within(newRow).getByText("New skill")).toBeTruthy();
    expect(within(newRow).getByText("Ship releases safely.")).toBeTruthy();
    expect(within(newRow).getByText("All of Acme")).toBeTruthy();

    expect(
      within(needsApprovalRowOf(strip, "triage")).getByText("Change"),
    ).toBeTruthy();
    expect(
      within(needsApprovalRowOf(strip, "legacy-hook")).getByText("Removal"),
    ).toBeTruthy();
    const scopeRow = needsApprovalRowOf(strip, "scope-only");
    expect(within(scopeRow).getByText("Where it applies")).toBeTruthy();
    expect(within(scopeRow).getByText("Only Checkout")).toBeTruthy();
    expect(
      within(needsApprovalRowOf(strip, "bundled")).getByText("Update · Traycer"),
    ).toBeTruthy();

    const competingRow = needsApprovalRowOf(strip, "traycer-review");
    const kind = within(competingRow).getByText("2 changes");
    expect(kind.className).toContain("text-warning-foreground");
    expect(within(competingRow).getByText("Customized")).toBeTruthy();
    expect(within(competingRow).getByText("Team review rules.")).toBeTruthy();
    expect(said(competingRow)).toContain("Release bot, Traycer · 25m");
  });

  it("drives Variation A header selection states and keeps row-body clicks separate from checkboxes", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("alpha", "alpha-w1", "Alpha workflow.", minutesAgo(90)),
      ordinaryChangeSkill("beta", "beta-w1", "Beta workflow.", minutesAgo(60)),
      ordinaryChangeSkill(
        "gamma",
        "gamma-w1",
        "Gamma workflow.",
        minutesAgo(30),
      ),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    // 0 ticked: Needs approval + count, disabled Decline/Accept, active Review with an agent, no X / closer look.
    const selectAll = within(strip).getByRole("checkbox", {
      name: "Select all waiting changes",
    });
    expect(selectAll.getAttribute("aria-checked")).toBe("false");
    expect(within(strip).getByText("Needs approval")).toBeTruthy();
    expect(
      within(strip).getByTestId("skills-needs-approval-count").textContent,
    ).toBe("3 waiting");
    expect(
      within(strip).getByRole("button", { name: "Decline" }).hasAttribute(
        "disabled",
      ),
    ).toBe(true);
    expect(
      within(strip).getByRole("button", { name: "Accept" }).hasAttribute(
        "disabled",
      ),
    ).toBe(true);
    expect(
      within(strip).getByRole("button", { name: "Review with an agent" }),
    ).toBeTruthy();
    expect(within(strip).queryByRole("button", { name: "Clear" })).toBeNull();
    expect(within(strip).queryByText(/closer look/i)).toBeNull();

    // Ticking one row moves header to mixed/indeterminate ("1 selected") without opening a dialog.
    await tickSkill(user, strip, "alpha");
    expect(screen.queryByRole("dialog")).toBeNull();
    const mixedHeader = within(strip).getByRole("checkbox", {
      name: "Clear selection",
    });
    expect(mixedHeader.getAttribute("aria-checked")).toBe("mixed");
    expect(mixedHeader.querySelector("svg.lucide-minus")).toBeTruthy();
    expect(within(strip).getByText("1 selected")).toBeTruthy();
    expect(
      within(strip).getByRole("button", { name: "Decline" }).hasAttribute(
        "disabled",
      ),
    ).toBe(false);
    expect(
      within(strip).getByRole("button", { name: "Accept" }).hasAttribute(
        "disabled",
      ),
    ).toBe(false);

    // Clicking a row body opens its review dialog without toggling its checkbox.
    await user.click(needsApprovalRowButton(strip, "beta", false));
    const dialog = await screen.findByRole("dialog", { name: "beta" });
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select beta" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(within(strip).getByText("1 selected")).toBeTruthy();

    // Clicking the indeterminate [-] header checkbox clears back to 0.
    await user.click(mixedHeader);
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select all waiting changes" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(within(strip).getByText("Needs approval")).toBeTruthy();

    // Clicking the unchecked [ ] header checkbox selects all 3 -> aria-checked="true".
    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    const allCheckedHeader = within(strip).getByRole("checkbox", {
      name: "Clear selection",
    });
    expect(allCheckedHeader.getAttribute("aria-checked")).toBe("true");
    expect(allCheckedHeader.querySelector("svg.lucide-check")).toBeTruthy();
    expect(within(strip).getByText("3 selected")).toBeTruthy();

    // Clicking the checked [✓] header checkbox clears back to 0.
    await user.click(allCheckedHeader);
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select all waiting changes" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(within(strip).getByText("Needs approval")).toBeTruthy();
  });

  it("hides checkboxes and action buttons for a member and notes that an admin decides", async () => {
    const shell = shellWithSettlement([
      {
        ...ordinaryChangeSkill(
          "triage",
          "triage-w1",
          "Sort incoming bugs.",
          minutesAgo(30),
        ),
        reviewer: false,
      },
    ]);
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(within(strip).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(strip).queryByRole("button", { name: "Accept" })).toBeNull();
    expect(within(strip).queryByRole("button", { name: "Decline" })).toBeNull();
    expect(
      within(strip).queryByRole("button", { name: "Review with an agent" }),
    ).toBeNull();
    expect(
      within(strip).getByRole("button", { name: "An admin decides." }),
    ).toBeTruthy();
  });
});

describe("Needs approval bulk Accept and Decline", () => {
  it("accepts straightforward changes (including a new skill as frozen and an uncustomized built-in update) immediately without confirmation", async () => {
    const uncustomizedBuiltIn = listedSkill({
      skillId: "copy-bundled",
      builtIn: { name: "bundled", settled: "bundled-v0" },
      shared: "bundled-v0",
      frozen: true,
      inUse: null,
      waiting: [
        waitingChange({
          version: "bundled-v1",
          name: "bundled",
          by: BY_TRAYCER,
          at: minutesAgo(45),
        }),
      ],
    });
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill(
        "triage",
        "triage-w1",
        "Sort bugs.",
        minutesAgo(60),
      ),
      uncustomizedBuiltIn,
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(shell.writes()).toHaveLength(3));
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "deploy",
        base: null,
        replaced: ["deploy-w1"],
        result: { version: "deploy-w1" },
        reason: "Accepted",
        frozen: true,
      },
      {
        kind: "reconcile",
        skillId: "triage",
        base: "triage-v1",
        replaced: ["triage-w1"],
        result: { version: "triage-w1" },
        reason: "Accepted",
        frozen: null,
      },
      {
        kind: "reconcile",
        skillId: "copy-bundled",
        base: "bundled-v0",
        replaced: ["bundled-v1"],
        result: { version: "bundled-v1" },
        reason: "Accepted",
        frozen: null,
      },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull(),
    );
  });

  it("opens the 2 changes review dialog directly when a single competing row is ticked alone", async () => {
    const shell = shellWithSettlement([
      competingBuiltInSkill(
        "copy-review",
        "traycer-review",
        "review-agent-w1",
        "review-traycer-w2",
        minutesAgo(25),
        minutesAgo(40),
        true,
      ),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(90)),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "traycer-review");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    const dialog = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(within(dialog).getByRole("tablist")).toBeTruthy();
    expect(within(dialog).getByText("Accepting one drops the other.")).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("asks one confirmation for a customized update alongside straightforward rows, honors Cancel, and settles all on confirm", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      customizedBuiltInUpdate(
        "copy-changed",
        "traycer-changed",
        "changed-traycer-v2",
        minutesAgo(30),
        { kind: "team", name: "Acme" },
      ),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    const confirm = await screen.findByRole("dialog", {
      name: "Accept 3 selected changes?",
    });
    expect(within(confirm).getByText("traycer-changed")).toBeTruthy();
    expect(within(confirm).getByText("Customized")).toBeTruthy();
    expect(
      within(confirm).getByText(
        "Accepting replaces your team's edits with Traycer's version.",
      ),
    ).toBeTruthy();
    expect(
      within(confirm).getByText(
        "Also accepting: deploy (new skill) and triage (change).",
      ),
    ).toBeTruthy();

    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shell.writes()).toEqual([]);
    expect(within(strip).getByText("3 selected")).toBeTruthy();

    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    const confirmAgain = await screen.findByRole("dialog", {
      name: "Accept 3 selected changes?",
    });
    await user.click(
      within(confirmAgain).getByRole("button", {
        name: "Replace & accept all 3",
      }),
    );

    await waitFor(() => expect(shell.writes()).toHaveLength(3));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull(),
    );
  });

  it("uses personal wording in the customized update confirmation on Personal", async () => {
    const shell = shellWithSettlement([
      customizedBuiltInUpdate(
        "copy-changed",
        "traycer-changed",
        "changed-traycer-v2",
        minutesAgo(30),
        { kind: "user", name: null },
      ),
    ]);
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "traycer-changed");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    const confirm = await screen.findByRole("dialog", {
      name: "Accept 1 selected change?",
    });
    expect(
      within(confirm).getByText(
        "Accepting replaces your edits with Traycer's version.",
      ),
    ).toBeTruthy();
    expect(
      within(confirm).getByRole("button", { name: "Replace & accept" }),
    ).toBeTruthy();
  });

  it("asks one confirmation for 2 changes alongside straightforward rows and accepts the unambiguous ones while skipping the competing row", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      competingBuiltInSkill(
        "copy-review",
        "traycer-review",
        "review-agent-w1",
        "review-traycer-w2",
        minutesAgo(25),
        minutesAgo(40),
        true,
      ),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    const confirm = await screen.findByRole("dialog", {
      name: "Accept selected changes?",
    });
    expect(within(confirm).getByText("traycer-review")).toBeTruthy();
    expect(within(confirm).getByText("2 changes")).toBeTruthy();
    expect(
      within(confirm).getByText(
        "Both Release bot's change and Traycer's update are waiting. Choose one or merge them before settling.",
      ),
    ).toBeTruthy();
    expect(
      within(confirm).getByText(
        "Ready to accept now: deploy (new skill) and triage (change).",
      ),
    ).toBeTruthy();

    await user.click(
      within(confirm).getByRole("button", { name: "Accept 2, skip 1" }),
    );

    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    expect(shell.writes().map((write) => write.skillId)).toEqual([
      "deploy",
      "triage",
    ]);
    await waitFor(() => {
      expect(
        queryNeedsApprovalRowButton(strip, "deploy", false),
      ).toBeNull();
      expect(
        queryNeedsApprovalRowButton(strip, "triage", false),
      ).toBeNull();
    });
    expect(
      needsApprovalRowButton(strip, "traycer-review", false),
    ).toBeTruthy();
    expect(within(strip).getByText("Needs approval")).toBeTruthy();
  });

  it("shows one combined confirmation covering both Customized and 2 changes warnings, never two sequential dialogs", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(90)),
      customizedBuiltInUpdate(
        "copy-changed",
        "traycer-changed",
        "changed-traycer-v2",
        minutesAgo(60),
        { kind: "team", name: "Acme" },
      ),
      competingBuiltInSkill(
        "copy-review",
        "traycer-review",
        "review-agent-w1",
        "review-traycer-w2",
        minutesAgo(25),
        minutesAgo(40),
        true,
      ),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    const confirm = await screen.findByRole("dialog", {
      name: "Accept selected changes?",
    });
    expect(within(confirm).getByText("2 changes")).toBeTruthy();
    expect(within(confirm).getByText("Customized")).toBeTruthy();
    expect(
      within(confirm).getByText(
        "Ready to accept now: triage (change) and traycer-changed (update from Traycer).",
      ),
    ).toBeTruthy();

    await user.click(
      within(confirm).getByRole("button", {
        name: "Replace & accept 2, skip 1",
      }),
    );

    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    expect(shell.writes().map((write) => write.skillId)).toEqual([
      "triage",
      "copy-changed",
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "triage", false)).toBeNull(),
    );
    expect(
      needsApprovalRowButton(strip, "traycer-review", false),
    ).toBeTruthy();
  });

  it("offers only Cancel and Review with an agent (no blind Accept) when multiple 2 changes rows are ticked alone", async () => {
    const shell = shellWithSettlement([
      competingBuiltInSkill(
        "copy-review",
        "traycer-review",
        "review-agent-w1",
        "review-traycer-w2",
        minutesAgo(25),
        minutesAgo(40),
        true,
      ),
      competingOrdinarySkill("notes", "notes-w1", "notes-w2", minutesAgo(70)),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    const confirm = await screen.findByRole("dialog", {
      name: "Accept selected changes?",
    });
    expect(within(confirm).getAllByText("2 changes")).toHaveLength(2);
    expect(within(confirm).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
      within(confirm).getByRole("button", { name: "Review with an agent" }),
    ).toBeTruthy();
    expect(within(confirm).queryByRole("button", { name: /accept/i })).toBeNull();
  });

  it("declines ordinary and customized source updates immediately without confirmation", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      customizedBuiltInUpdate(
        "copy-changed",
        "traycer-changed",
        "changed-traycer-v2",
        minutesAgo(30),
        { kind: "team", name: "Acme" },
      ),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Decline" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "triage",
        base: "triage-v1",
        replaced: ["triage-w1"],
        result: { version: "triage-v1" },
        reason: "Declined",
        frozen: null,
      },
      {
        kind: "reconcile",
        skillId: "copy-changed",
        base: "copy-changed-ours",
        replaced: ["changed-traycer-v2"],
        result: { version: "copy-changed-ours" },
        reason: "Declined",
        frozen: null,
      },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull(),
    );
  });

  it("confirms bulk Decline when a 2 changes row is included, offering Decline both alone or Decline all N with other rows", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(90)),
      competingBuiltInSkill(
        "copy-review",
        "traycer-review",
        "review-agent-w1",
        "review-traycer-w2",
        minutesAgo(25),
        minutesAgo(40),
        true,
      ),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    // Single 2 changes row ticked alone -> Decline both.
    await tickSkill(user, strip, "traycer-review");
    await user.click(within(strip).getByRole("button", { name: "Decline" }));
    const soloConfirm = await screen.findByRole("dialog", {
      name: "Decline selected changes?",
    });
    expect(
      within(soloConfirm).getByText(
        "Declining drops both Release bot's change and Traycer's update.",
      ),
    ).toBeTruthy();
    expect(
      within(soloConfirm).getByRole("button", { name: "Decline both" }),
    ).toBeTruthy();
    await user.click(
      within(soloConfirm).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Add an ordinary row -> Also declining + Decline all 2 settles every waiting version.
    await tickSkill(user, strip, "triage");
    await user.click(within(strip).getByRole("button", { name: "Decline" }));
    const bothConfirm = await screen.findByRole("dialog", {
      name: "Decline selected changes?",
    });
    expect(
      within(bothConfirm).getByText("Also declining: triage (change)."),
    ).toBeTruthy();
    await user.click(
      within(bothConfirm).getByRole("button", { name: "Decline all 2" }),
    );

    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "triage",
        base: "triage-v1",
        replaced: ["triage-w1"],
        result: { version: "triage-v1" },
        reason: "Declined",
        frozen: null,
      },
      {
        kind: "reconcile",
        skillId: "copy-review",
        base: "copy-review-ours",
        replaced: ["review-agent-w1", "review-traycer-w2"],
        result: { version: "copy-review-ours" },
        reason: "Declined",
        frozen: null,
      },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Needs approval" })).toBeNull(),
    );
  });
});

describe("2 changes competing review dialog", () => {
  it("switches tabs between competing diffs and settles all waiting versions with the active tab or Decline both", async () => {
    const competing = competingBuiltInSkill(
      "copy-review",
      "traycer-review",
      "review-agent-w1",
      "review-traycer-w2",
      minutesAgo(25),
      minutesAgo(40),
      true,
    );
    const shell = shellWithSettlement([competing]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "traycer-review", false));
    const dialog = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(within(dialog).getByText("2 changes waiting")).toBeTruthy();
    expect(
      within(dialog).getByText("Accepting one drops the other."),
    ).toBeTruthy();
    const tablist = within(dialog).getByRole("tablist");
    const releaseTab = within(tablist).getByRole("tab", {
      name: /Release bot/,
    });
    const traycerTab = within(tablist).getByRole("tab", { name: /Traycer/ });
    expect(releaseTab.getAttribute("aria-selected")).toBe("true");
    expect(
      (await within(dialog).findByTestId("diff-patch")).textContent,
    ).toContain("Proposed review-agent-w1 for copy-review.");
    expect(within(dialog).getByText("Yours")).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Accept Release bot's" }),
    ).toBeTruthy();

    await user.click(traycerTab);
    expect(traycerTab.getAttribute("aria-selected")).toBe("true");
    expect(
      (await within(dialog).findByTestId("diff-patch")).textContent,
    ).toContain("Proposed review-traycer-w2 for copy-review.");
    const acceptTraycer = within(dialog).getByRole("button", {
      name: "Accept Traycer's",
    });
    await waitFor(() => expect(acceptTraycer.hasAttribute("disabled")).toBe(false));
    await user.click(acceptTraycer);

    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    expect(shell.writes()[0]).toEqual({
      kind: "reconcile",
      skillId: "copy-review",
      base: "copy-review-ours",
      replaced: ["review-agent-w1", "review-traycer-w2"],
      result: { version: "review-traycer-w2" },
      reason: "Accepted",
      frozen: null,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("declines both competing changes while keeping the shared version", async () => {
    const shell = shellWithSettlement([
      competingBuiltInSkill(
        "copy-review",
        "traycer-review",
        "review-agent-w1",
        "review-traycer-w2",
        minutesAgo(25),
        minutesAgo(40),
        true,
      ),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "traycer-review", false));
    const dialog = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    await within(dialog).findByTestId("diff-patch");
    const declineBoth = within(dialog).getByRole("button", {
      name: "Decline both",
    });
    await waitFor(() => expect(declineBoth.hasAttribute("disabled")).toBe(false));
    await user.click(declineBoth);

    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    expect(shell.writes()[0]).toEqual({
      kind: "reconcile",
      skillId: "copy-review",
      base: "copy-review-ours",
      replaced: ["review-agent-w1", "review-traycer-w2"],
      result: { version: "copy-review-ours" },
      reason: "Declined",
      frozen: null,
    });
  });

  it("lets a member inspect both tabs of a 2 changes dialog with Waiting for an admin and Close", async () => {
    const shell = shellWithSettlement([
      competingBuiltInSkill(
        "copy-review",
        "traycer-review",
        "review-agent-w1",
        "review-traycer-w2",
        minutesAgo(25),
        minutesAgo(40),
        false,
      ),
    ]);
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "traycer-review", false));
    const dialog = await screen.findByRole("dialog", {
      name: "traycer-review",
    });
    expect(within(dialog).getByText("Waiting for an admin")).toBeTruthy();
    expect(
      within(dialog).getAllByRole("button", { name: "Close" }).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      within(dialog).queryByRole("button", { name: "Decline both" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: "Merge with an agent" }),
    ).toBeNull();
    expect(
      within(dialog).queryByRole("button", { name: /^Accept/ }),
    ).toBeNull();

    expect(
      (await within(dialog).findByTestId("diff-patch")).textContent,
    ).toContain("Proposed review-agent-w1 for copy-review.");
    await user.click(within(dialog).getByRole("tab", { name: /Traycer/ }));
    expect(
      (await within(dialog).findByTestId("diff-patch")).textContent,
    ).toContain("Proposed review-traycer-w2 for copy-review.");
  });
});
