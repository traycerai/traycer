import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  NO_MARK,
  OWN_LOOK,
  markCounts,
  mascotMarkup,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { environmentPick } from "@/lib/skill-store/skills-pick";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { holdDrawing } from "./diff-drawing-gate";
import {
  ACME_PLACE,
  bySource,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  answered,
  byBot,
  byBotChat,
  byPerson,
  findNotice,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  needsApprovalRowOf,
  noticeIsShown,
  queryNeedsApprovalRowButton,
  said,
  spriteIn,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type SkillSource,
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
    mode: "supervised",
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
    mode: "supervised",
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

/** A skill imported from acme/skills, the repository's own text at `settled`. */
function importedFrom(settled: string): SkillSource {
  return {
    label: "acme/skills",
    refKind: "branch",
    ref: "main",
    commitSha: "4f2a9c1000000000000000000000000000000000",
    subpath: "",
    settled,
  };
}

function customizedRepositoryUpdate(input: {
  readonly at: number;
  readonly owner: ListedSkill["owner"];
}): ListedSkill {
  const skillId = "copy-changed";
  const name = "imported-notes";
  return listedSkill({
    skillId,
    owner: input.owner,
    customized: true,
    source: importedFrom(`${skillId}-settled`),
    shared: `${skillId}-ours`,
    mode: "supervised",
    inUse: {
      version: `${skillId}-ours`,
      name,
      description: "Team edits of an import.",
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(180),
    },
    waiting: [
      waitingChange({
        version: "changed-source-v2",
        name,
        by: bySource("acme/skills"),
        reason: "",
        at: input.at,
      }),
    ],
  });
}

function competingImportedSkill(input: {
  readonly reviewer: boolean;
}): ListedSkill {
  const skillId = "copy-review";
  const name = "review-rules";
  return listedSkill({
    skillId,
    reviewer: input.reviewer,
    customized: true,
    source: importedFrom(`${skillId}-settled`),
    shared: `${skillId}-ours`,
    mode: "supervised",
    inUse: {
      version: `${skillId}-ours`,
      name,
      description: "Team review rules.",
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(180),
    },
    waiting: [
      waitingChange({
        version: "review-agent-w1",
        name,
        by: byBot("Release bot"),
        reason: "Added release checks.",
        at: minutesAgo(25),
      }),
      waitingChange({
        version: "review-source-w2",
        name,
        by: bySource("acme/skills"),
        reason: "",
        at: minutesAgo(40),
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
    mode: "supervised",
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
      mode: "supervised",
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
      mode: "supervised",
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
      source: importedFrom("bundled-v0"),
      shared: "bundled-v0",
      mode: "supervised",
      inUse: {
        version: "bundled-v0",
        name: "bundled",
        description: null,
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(180),
      },
      waiting: [
        waitingChange({
          version: "bundled-v1",
          name: "bundled",
          description: "Fresh upstream rules.",
          by: bySource("acme/skills"),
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
      competingImportedSkill({ reviewer: true }),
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
      within(needsApprovalRowOf(strip, "bundled")).getByText(
        "Update · acme/skills",
      ),
    ).toBeTruthy();

    const competingRow = needsApprovalRowOf(strip, "review-rules");
    const kind = within(competingRow).getByText("2 changes");
    expect(kind.className).toContain("text-warning-foreground");
    expect(within(competingRow).getByText("Customized")).toBeTruthy();
    expect(within(competingRow).getByText("Team review rules.")).toBeTruthy();
    expect(said(competingRow)).toContain("Release bot, acme/skills · 25m");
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
      within(strip)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(strip)
        .getByRole("button", { name: "Accept" })
        .hasAttribute("disabled"),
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
      within(strip)
        .getByRole("button", { name: "Decline" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      within(strip)
        .getByRole("button", { name: "Accept" })
        .hasAttribute("disabled"),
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
  it("accepts straightforward changes (including a new skill on how new skills start here and an uncustomized repository update) immediately without confirmation", async () => {
    const uncustomizedImport = listedSkill({
      skillId: "copy-bundled",
      source: importedFrom("bundled-v0"),
      shared: "bundled-v0",
      mode: "supervised",
      inUse: {
        version: "bundled-v0",
        name: "bundled",
        description: null,
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(180),
      },
      waiting: [
        waitingChange({
          version: "bundled-v1",
          name: "bundled",
          by: bySource("acme/skills"),
          at: minutesAgo(45),
        }),
      ],
    });
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      uncustomizedImport,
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
        mode: "self_evolving",
      },
      {
        kind: "reconcile",
        skillId: "triage",
        base: "triage-v1",
        replaced: ["triage-w1"],
        result: { version: "triage-w1" },
        reason: "Accepted",
        mode: null,
      },
      {
        kind: "reconcile",
        skillId: "copy-bundled",
        base: "bundled-v0",
        replaced: ["bundled-v1"],
        result: { version: "bundled-v1" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
  });

  it("opens the 2 changes review dialog directly when a single competing row is ticked alone", async () => {
    const shell = shellWithSettlement([
      competingImportedSkill({ reviewer: true }),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(90)),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "review-rules");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    expect(within(dialog).getByRole("tablist")).toBeTruthy();
    expect(
      within(dialog).getByText("Accepting one drops the other."),
    ).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("asks one confirmation for a customized update alongside straightforward rows, honors Cancel, and settles all on confirm", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      customizedRepositoryUpdate({
        at: minutesAgo(30),
        owner: { kind: "team", name: "Acme" },
      }),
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
    expect(within(confirm).getByText("imported-notes")).toBeTruthy();
    expect(within(confirm).getByText("Customized")).toBeTruthy();
    expect(
      within(confirm).getByText(
        "Accepting replaces your team's edits with acme/skills's version.",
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
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "deploy",
        base: null,
        replaced: ["deploy-w1"],
        result: { version: "deploy-w1" },
        reason: "Accepted",
        mode: "self_evolving",
      },
      {
        kind: "reconcile",
        skillId: "triage",
        base: "triage-v1",
        replaced: ["triage-w1"],
        result: { version: "triage-w1" },
        reason: "Accepted",
        mode: null,
      },
      {
        kind: "reconcile",
        skillId: "copy-changed",
        base: "copy-changed-ours",
        replaced: ["changed-source-v2"],
        result: { version: "changed-source-v2" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
  });

  it("uses personal wording in the customized update confirmation on Personal", async () => {
    const shell = shellWithSettlement([
      customizedRepositoryUpdate({
        at: minutesAgo(30),
        owner: { kind: "user", name: null },
      }),
    ]);
    mountSkillsPage(shell, "personal", "owner");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "imported-notes");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    const confirm = await screen.findByRole("dialog", {
      name: "Accept 1 selected change?",
    });
    expect(
      within(confirm).getByText(
        "Accepting replaces your edits with acme/skills's version.",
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
      competingImportedSkill({ reviewer: true }),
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
    expect(within(confirm).getByText("review-rules")).toBeTruthy();
    expect(within(confirm).getByText("2 changes")).toBeTruthy();
    expect(
      within(confirm).getByText(
        "Both Release bot's change and acme/skills's update are waiting. Choose one or merge them before settling.",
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
      expect(queryNeedsApprovalRowButton(strip, "deploy", false)).toBeNull();
      expect(queryNeedsApprovalRowButton(strip, "triage", false)).toBeNull();
    });
    expect(needsApprovalRowButton(strip, "review-rules", false)).toBeTruthy();
    expect(within(strip).getByText("Needs approval")).toBeTruthy();
  });

  it("shows one combined confirmation covering both Customized and 2 changes warnings, never two sequential dialogs", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(90)),
      customizedRepositoryUpdate({
        at: minutesAgo(60),
        owner: { kind: "team", name: "Acme" },
      }),
      competingImportedSkill({ reviewer: true }),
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
        "Ready to accept now: triage (change) and imported-notes (update from acme/skills).",
      ),
    ).toBeTruthy();

    await user.click(
      within(confirm).getByRole("button", {
        name: "Replace & accept 2, skip 1",
      }),
    );

    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "triage",
        base: "triage-v1",
        replaced: ["triage-w1"],
        result: { version: "triage-w1" },
        reason: "Accepted",
        mode: null,
      },
      {
        kind: "reconcile",
        skillId: "copy-changed",
        base: "copy-changed-ours",
        replaced: ["changed-source-v2"],
        result: { version: "changed-source-v2" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "triage", false)).toBeNull(),
    );
    expect(needsApprovalRowButton(strip, "review-rules", false)).toBeTruthy();
  });

  it("offers only Cancel and Review with an agent (no blind Accept) when multiple 2 changes rows are ticked alone", async () => {
    const shell = shellWithSettlement([
      competingImportedSkill({ reviewer: true }),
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
    expect(
      within(confirm).getByRole("button", { name: "Cancel" }),
    ).toBeTruthy();
    expect(
      within(confirm).getByRole("button", { name: "Review with an agent" }),
    ).toBeTruthy();
    expect(
      within(confirm).queryByRole("button", { name: /accept/i }),
    ).toBeNull();
  });

  it("declines ordinary and customized source updates immediately without confirmation", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      customizedRepositoryUpdate({
        at: minutesAgo(30),
        owner: { kind: "team", name: "Acme" },
      }),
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
        mode: null,
      },
      {
        kind: "reconcile",
        skillId: "copy-changed",
        base: "copy-changed-ours",
        replaced: ["changed-source-v2"],
        result: { version: "copy-changed-ours" },
        reason: "Declined",
        mode: null,
      },
    ]);
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
  });

  it("confirms bulk Decline when a 2 changes row is included, offering Decline both alone or Decline all N with other rows", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(90)),
      competingImportedSkill({ reviewer: true }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    // Single 2 changes row ticked alone -> Decline both.
    await tickSkill(user, strip, "review-rules");
    await user.click(within(strip).getByRole("button", { name: "Decline" }));
    const soloConfirm = await screen.findByRole("dialog", {
      name: "Decline selected changes?",
    });
    expect(
      within(soloConfirm).getByText(
        "Declining drops both Release bot's change and acme/skills's update.",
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
        mode: null,
      },
      {
        kind: "reconcile",
        skillId: "copy-review",
        base: "copy-review-ours",
        replaced: ["review-agent-w1", "review-source-w2"],
        result: { version: "copy-review-ours" },
        reason: "Declined",
        mode: null,
      },
    ]);
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
  });
});

describe("2 changes competing review dialog", () => {
  it("switches tabs between competing diffs and settles all waiting versions with the active tab or Decline both", async () => {
    const competing = competingImportedSkill({ reviewer: true });
    const shell = shellWithSettlement([competing]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    expect(within(dialog).getByText("2 changes waiting")).toBeTruthy();
    expect(
      within(dialog).getByText("Accepting one drops the other."),
    ).toBeTruthy();
    const tablist = within(dialog).getByRole("tablist", {
      name: "Waiting proposals",
    });
    const releaseTab = within(tablist).getByRole("tab", {
      name: /Release bot/,
    });
    const sourceTab = within(tablist).getByRole("tab", {
      name: /acme\/skills/,
    });
    expect(releaseTab.getAttribute("aria-selected")).toBe("true");
    expect(
      (await within(dialog).findByTestId("diff-patch")).textContent,
    ).toContain("Proposed review-agent-w1 for copy-review.");
    expect(within(dialog).getByText("Yours")).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Accept Release bot's" }),
    ).toBeTruthy();

    await user.click(sourceTab);
    expect(sourceTab.getAttribute("aria-selected")).toBe("true");
    expect(
      (await within(dialog).findByTestId("diff-patch")).textContent,
    ).toContain("Proposed review-source-w2 for copy-review.");
    const acceptSource = within(dialog).getByRole("button", {
      name: "Accept acme/skills's",
    });
    await waitFor(() =>
      expect(acceptSource.hasAttribute("disabled")).toBe(false),
    );
    await user.click(acceptSource);

    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    expect(shell.writes()[0]).toEqual({
      kind: "reconcile",
      skillId: "copy-review",
      base: "copy-review-ours",
      replaced: ["review-agent-w1", "review-source-w2"],
      result: { version: "review-source-w2" },
      reason: "Accepted",
      mode: null,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("declines both competing changes while keeping the shared version", async () => {
    const shell = shellWithSettlement([
      competingImportedSkill({ reviewer: true }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    await within(dialog).findByTestId("diff-patch");
    const declineBoth = within(dialog).getByRole("button", {
      name: "Decline both",
    });
    await waitFor(() =>
      expect(declineBoth.hasAttribute("disabled")).toBe(false),
    );
    await user.click(declineBoth);

    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    expect(shell.writes()[0]).toEqual({
      kind: "reconcile",
      skillId: "copy-review",
      base: "copy-review-ours",
      replaced: ["review-agent-w1", "review-source-w2"],
      result: { version: "copy-review-ours" },
      reason: "Declined",
      mode: null,
    });
  });

  it("lets a member inspect both tabs of a 2 changes dialog with Waiting for an admin and Close", async () => {
    const shell = shellWithSettlement([
      competingImportedSkill({ reviewer: false }),
    ]);
    shell.reviewer = false;
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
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
    await user.click(within(dialog).getByRole("tab", { name: /acme\/skills/ }));
    expect(
      (await within(dialog).findByTestId("diff-patch")).textContent,
    ).toContain("Proposed review-source-w2 for copy-review.");
  });

  it("renders a matching tabpanel for the active tab, locks tabs while settling, and advances cleanly without a stale notice", async () => {
    const shell = shellWithSettlement([
      competingImportedSkill({ reviewer: true }),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(10)),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    const releaseTab = within(dialog).getByRole("tab", {
      name: /Release bot/,
    });
    const sourceTab = within(dialog).getByRole("tab", { name: /acme\/skills/ });
    const panelId = releaseTab.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    const panel = within(dialog).getByRole("tabpanel");
    expect(panel.id).toBe(panelId);
    await within(panel).findByTestId("diff-patch");

    const acceptRelease = within(dialog).getByRole("button", {
      name: "Accept Release bot's",
    });
    await waitFor(() =>
      expect(acceptRelease.hasAttribute("disabled")).toBe(false),
    );
    const releaseWrite = shell.hold("write");
    try {
      await user.click(acceptRelease);
      await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));

      expect(releaseTab.hasAttribute("disabled")).toBe(true);
      expect(sourceTab.hasAttribute("disabled")).toBe(true);
      await user.click(sourceTab);
      expect(releaseTab.getAttribute("aria-selected")).toBe("true");
      expect(
        within(dialog)
          .getByRole("button", { name: "Accept Release bot's" })
          .hasAttribute("disabled"),
      ).toBe(true);
    } finally {
      releaseWrite();
    }

    expect(await screen.findByRole("dialog", { name: "triage" })).toBeTruthy();
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });

  it("keeps the competing footer mounted across the post-write reread after a single-change review gains a competing change", async () => {
    const beta = ordinaryChangeSkill(
      "beta",
      "beta-w1",
      "Beta rules.",
      minutesAgo(60),
    );
    const gamma = ordinaryChangeSkill(
      "gamma",
      "gamma-w1",
      "Gamma rules.",
      minutesAgo(20),
    );
    const secondChange = waitingChange({
      version: "beta-w2",
      name: "beta",
      by: byBot("Release bot"),
      reason: "Second competing edit.",
      at: minutesAgo(10),
    });
    const shell = shellWithSettlement([beta, gamma]);
    shell.addVersion(
      "beta-w2",
      { "SKILL.md": "Proposed beta-w2 for beta.\n" },
      { name: "beta" },
    );
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "beta", false));
    const dialog = await screen.findByRole("dialog", { name: "beta" });
    expect(within(dialog).queryByRole("tablist")).toBeNull();
    expect(within(dialog).getByText(/Change from Dana/)).toBeTruthy();

    shell.skills = [
      { ...beta, waiting: [beta.waiting[0], secondChange] },
      gamma,
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    expect(await within(dialog).findByRole("tablist")).toBeTruthy();
    expect(within(dialog).getByText("2 changes waiting")).toBeTruthy();
    await within(dialog).findByTestId("diff-patch");
    const acceptDana = within(dialog).getByRole("button", {
      name: "Accept Dana's",
    });
    await waitFor(() =>
      expect(acceptDana.hasAttribute("disabled")).toBe(false),
    );

    const listCallsBefore = shell.callsTo("list").length;
    const releaseList = shell.hold("list");
    try {
      await user.click(acceptDana);
      await waitFor(() => expect(shell.writes()).toHaveLength(1));
      await waitFor(() =>
        expect(shell.callsTo("list").length).toBeGreaterThan(listCallsBefore),
      );

      const held = screen.getByRole("dialog", { name: "beta" });
      expect(within(held).getByRole("tablist")).toBeTruthy();
      expect(
        within(held)
          .getByRole("button", { name: "Accept Dana's" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(held)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(true);
    } finally {
      releaseList();
    }

    expect(await screen.findByRole("dialog", { name: "gamma" })).toBeTruthy();
    expect(noticeIsShown("This changed while you were looking.")).toBe(false);
  });
});

describe("Needs approval selection lifecycle and bulk settlement outcomes", () => {
  it("resets ticked selection when switching picks within the same environment and returning", async () => {
    const releaseTask = {
      kind: "factory",
      taskId: "task-release",
      name: "Release",
    } as const;
    const hotfixTask = {
      kind: "factory",
      taskId: "task-hotfix",
      name: "Hotfix",
    } as const;
    const releaseSkill = listedSkill({
      skillId: "release-skill",
      shared: "release-v1",
      mode: "supervised",
      inUse: {
        version: "release-v1",
        name: "release-skill",
        description: "Release checks.",
        places: [releaseTask],
        changedAt: minutesAgo(120),
      },
      waiting: [
        waitingChange({
          version: "release-w1",
          name: "release-skill",
          places: [releaseTask],
          at: minutesAgo(60),
        }),
      ],
    });
    const hotfixSkill = listedSkill({
      skillId: "hotfix-skill",
      shared: "hotfix-v1",
      mode: "supervised",
      inUse: {
        version: "hotfix-v1",
        name: "hotfix-skill",
        description: "Hotfix checks.",
        places: [hotfixTask],
        changedAt: minutesAgo(120),
      },
      waiting: [
        waitingChange({
          version: "hotfix-w1",
          name: "hotfix-skill",
          places: [hotfixTask],
          at: minutesAgo(30),
        }),
      ],
    });
    mountSkillsPage(
      shellWithSettlement([releaseSkill, hotfixSkill]),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "release-skill");
    await tickSkill(user, strip, "hotfix-skill");
    expect(within(strip).getByText("2 selected")).toBeTruthy();

    act(() =>
      useSkillsPickStore.getState().setPick({
        kind: "task",
        taskId: "task-release",
        name: "Release",
        environment: ACME_PLACE,
      }),
    );
    await waitFor(() =>
      expect(
        queryNeedsApprovalRowButton(strip, "hotfix-skill", false),
      ).toBeNull(),
    );
    expect(within(strip).getByText("Needs approval")).toBeTruthy();
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select release-skill" })
        .getAttribute("aria-checked"),
    ).toBe("false");

    act(() =>
      useSkillsPickStore.getState().setPick(environmentPick(ACME_PLACE)),
    );
    await waitFor(() =>
      expect(needsApprovalRowButton(strip, "hotfix-skill", false)).toBeTruthy(),
    );
    expect(within(strip).getByText("Needs approval")).toBeTruthy();
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select release-skill" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select hotfix-skill" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("prunes a settled skill from selection so a later waiting change on it is not pre-checked", async () => {
    const alpha = ordinaryChangeSkill(
      "alpha",
      "alpha-w1",
      "Alpha workflow.",
      minutesAgo(90),
    );
    const beta = ordinaryChangeSkill(
      "beta",
      "beta-w1",
      "Beta workflow.",
      minutesAgo(60),
    );
    const shell = shellWithSettlement([alpha, beta]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "alpha");
    await tickSkill(user, strip, "beta");
    expect(within(strip).getByText("2 selected")).toBeTruthy();

    shell.skills = [{ ...alpha, waiting: [] }, beta];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "alpha", false)).toBeNull(),
    );
    expect(within(strip).getByText("1 selected")).toBeTruthy();

    shell.skills = [
      ordinaryChangeSkill(
        "alpha",
        "alpha-w2",
        "Alpha workflow.",
        minutesAgo(5),
      ),
      beta,
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });
    await waitFor(() =>
      expect(needsApprovalRowButton(strip, "alpha", false)).toBeTruthy(),
    );
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select alpha" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select beta" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(within(strip).getByText("1 selected")).toBeTruthy();
  });

  it("auto-closes the bulk confirmation dialog if a background refetch resolves the competing row", async () => {
    const triage = ordinaryChangeSkill(
      "triage",
      "triage-w1",
      "Sort bugs.",
      minutesAgo(60),
    );
    const competing = competingImportedSkill({ reviewer: true });
    const shell = shellWithSettlement([triage, competing]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    await screen.findByRole("dialog", { name: "Accept selected changes?" });

    shell.skills = [triage, { ...competing, waiting: [] }];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select triage" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("keeps the Accept 1, skip 1 button steady during the post-write reread, then closes and clears selection", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      competingImportedSkill({ reviewer: true }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    const confirm = await screen.findByRole("dialog", {
      name: "Accept selected changes?",
    });

    const releaseList = shell.hold("list");
    try {
      await user.click(
        within(confirm).getByRole("button", { name: "Accept 1, skip 1" }),
      );
      await waitFor(() => expect(shell.writes()).toHaveLength(1));
      await waitFor(() => expect(shell.callsTo("list")).toHaveLength(2));

      const stillOpen = screen.getByRole("dialog", {
        name: "Accept selected changes?",
      });
      const primary = within(stillOpen).getByRole("button", {
        name: "Accept 1, skip 1",
      });
      expect(primary.hasAttribute("disabled")).toBe(true);
    } finally {
      releaseList();
    }

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "triage", false)).toBeNull(),
    );
    expect(needsApprovalRowButton(strip, "review-rules", false)).toBeTruthy();
    expect(within(strip).getByText("Needs approval")).toBeTruthy();
  });

  it("reports a partial bulk accept when one change is stale, and clears selection", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
    ]);
    shell.onWrite = (operation) => {
      const skillId = String(operation.skillId);
      if (skillId === "deploy") {
        shell.skills = shell.skills.map((skill) =>
          skill.skillId === "deploy" ? { ...skill, waiting: [] } : skill,
        );
        return answered({
          outcome: "live",
          skillId: "deploy",
          version: "settled-deploy",
        });
      }
      return { status: 409, body: { outcome: "stale" } };
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    expect(
      await findNotice(
        "Accepted 1 of 2. The rest changed or couldn't be saved.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "deploy", false)).toBeNull(),
    );
    expect(needsApprovalRowButton(strip, "triage", false)).toBeTruthy();
    expect(within(strip).getByText("Needs approval")).toBeTruthy();
  });

  it("reports changed while looking when every selected change is stale, and clears selection", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
    ]);
    shell.onWrite = () => ({ status: 409, body: { outcome: "stale" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    expect(
      await findNotice("This changed while you were looking."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(within(strip).getByText("Needs approval")).toBeTruthy(),
    );
  });

  it("shows an error notice and keeps selection and confirmation dialog intact when every write fails", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      customizedRepositoryUpdate({
        at: minutesAgo(30),
        owner: { kind: "team", name: "Acme" },
      }),
    ]);
    shell.onWrite = () => ({ status: 500, body: { code: "internal_error" } });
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
      name: "Accept 2 selected changes?",
    });

    await user.click(
      within(confirm).getByRole("button", { name: "Replace & accept all 2" }),
    );

    expect(
      await findNotice("Couldn't accept the selected changes."),
    ).toBeTruthy();
    const stillOpen = screen.getByRole("dialog", {
      name: "Accept 2 selected changes?",
    });
    expect(
      within(stillOpen)
        .getByRole("button", { name: "Replace & accept all 2" })
        .hasAttribute("disabled"),
    ).toBe(false);
    await user.click(within(stillOpen).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(strip).getByText("2 selected")).toBeTruthy();
  });

  it.each(["succeeds", "fails"] as const)(
    "stops remaining bulk writes and emits no leaked toast when sign-in ends while item 1 %s",
    async (firstOutcome) => {
      const shell = shellWithSettlement([
        newSkillProposal(
          "deploy",
          "deploy-w1",
          "Ship releases.",
          minutesAgo(90),
        ),
        ordinaryChangeSkill(
          "triage",
          "triage-w1",
          "Sort bugs.",
          minutesAgo(60),
        ),
      ]);
      if (firstOutcome === "fails") {
        shell.onWrite = () => ({
          status: 500,
          body: { code: "internal_error" },
        });
      }
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const originalSignIn: ChosenSignIn = {
        identityGeneration: 1,
        accountGeneration: 1,
        sessionFamily: "first-session",
        userId: SIGNED_IN_USER,
      };
      const signedOutSignIn: ChosenSignIn = {
        identityGeneration: 2,
        accountGeneration: 2,
        sessionFamily: null,
        userId: null,
      };
      let activeSignIn: ChosenSignIn = originalSignIn;
      vi.spyOn(harness.auth, "chosenSignIn").mockImplementation(
        () => activeSignIn,
      );
      vi.spyOn(harness.auth, "signInCurrent").mockImplementation(
        (chosen) =>
          chosen.identityGeneration === activeSignIn.identityGeneration &&
          chosen.accountGeneration === activeSignIn.accountGeneration &&
          chosen.sessionFamily === activeSignIn.sessionFamily &&
          chosen.userId === activeSignIn.userId,
      );
      const user = userEvent.setup();
      const strip = await screen.findByRole("region", {
        name: "Needs approval",
      });

      await user.click(
        within(strip).getByRole("checkbox", {
          name: "Select all waiting changes",
        }),
      );
      const releaseWrite = shell.hold("write");
      try {
        await user.click(within(strip).getByRole("button", { name: "Accept" }));
        await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));

        activeSignIn = signedOutSignIn;
        act(() =>
          useAuthStore.setState({
            status: "signed-out",
            profile: null,
            contextMetadata: null,
            shareableTeams: [],
            subscriptionStatus: null,
          }),
        );
      } finally {
        releaseWrite();
      }

      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      expect(shell.callsTo("write")).toHaveLength(1);
      expect(document.querySelectorAll("[data-sonner-toast]")).toHaveLength(0);
    },
  );

  it("shows the active change's reason in a competing diff tab and keeps Accept and Decline disabled across tab switches until redrawn", async () => {
    const shell = shellWithSettlement([
      competingImportedSkill({ reviewer: true }),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    expect(within(dialog).getByText("Added release checks.")).toBeTruthy();
    await within(dialog).findByTestId("diff-patch");
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Accept Release bot's" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    const releaseDraw = holdDrawing();
    try {
      await user.click(
        within(dialog).getByRole("tab", { name: /acme\/skills/ }),
      );
      expect(
        within(dialog)
          .getByRole("button", { name: "Accept acme/skills's" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(true);

      await user.click(
        within(dialog).getByRole("tab", { name: /Release bot/ }),
      );
      expect(within(dialog).getByText("Added release checks.")).toBeTruthy();
      expect(
        within(dialog)
          .getByRole("button", { name: "Accept Release bot's" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(true);

      act(() => releaseDraw());
      await waitFor(() => {
        expect(
          within(dialog)
            .getByRole("button", { name: "Accept Release bot's" })
            .hasAttribute("disabled"),
        ).toBe(false);
        expect(
          within(dialog)
            .getByRole("button", { name: "Decline both" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
    } finally {
      releaseDraw();
    }
  });

  it("disables Needs approval controls while a single-skill write is in flight and re-enables them once it finishes", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("alpha", "alpha-w1", "Alpha rules.", minutesAgo(90)),
      ordinaryChangeSkill("beta", "beta-w1", "Beta rules.", minutesAgo(60)),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "alpha", false));
    const dialog = await screen.findByRole("dialog", { name: "alpha" });
    await within(dialog).findByTestId("diff-patch");
    const accept = within(dialog).getByRole("button", { name: "Accept" });
    await waitFor(() => expect(accept.hasAttribute("disabled")).toBe(false));

    const releaseWrite = shell.hold("write");
    try {
      await user.click(accept);
      await waitFor(() => expect(shell.callsTo("write")).toHaveLength(1));

      await user.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      expect(
        within(strip)
          .getByRole("checkbox", { name: "Select all waiting changes" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(strip)
          .getByRole("checkbox", { name: "Select alpha" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(strip)
          .getByRole("checkbox", { name: "Select beta" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(strip)
          .getByRole("button", { name: "Review with an agent" })
          .hasAttribute("disabled"),
      ).toBe(true);
    } finally {
      releaseWrite();
    }

    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "alpha", false)).toBeNull(),
    );
    const selectBeta = within(strip).getByRole("checkbox", {
      name: "Select beta",
    });
    await waitFor(() =>
      expect(selectBeta.hasAttribute("disabled")).toBe(false),
    );
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select all waiting changes" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      within(strip)
        .getByRole("button", { name: "Review with an agent" })
        .hasAttribute("disabled"),
    ).toBe(false);

    await user.click(selectBeta);
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(shell.writes()).toHaveLength(2));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Needs approval" }),
      ).toBeNull(),
    );
  });

  it("emits an error notice rather than Accepted 0 of N when every bulk write answers with a non-live outcome", async () => {
    const shell = shellWithSettlement([
      newSkillProposal("deploy", "deploy-w1", "Ship releases.", minutesAgo(90)),
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
    ]);
    shell.onWrite = (operation) =>
      answered({ outcome: "waiting", skillId: String(operation.skillId) });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    expect(
      await findNotice("Couldn't accept the selected changes."),
    ).toBeTruthy();
    expect(
      noticeIsShown("Accepted 0 of 2. The rest changed or couldn't be saved."),
    ).toBe(false);
    expect(within(strip).getByText("2 selected")).toBeTruthy();
  });

  it("auto-closes the bulk confirmation dialog when a selected customized update is replaced by a newer version", async () => {
    const triage = ordinaryChangeSkill(
      "triage",
      "triage-w1",
      "Sort bugs.",
      minutesAgo(60),
    );
    const customized = customizedRepositoryUpdate({
      at: minutesAgo(30),
      owner: { kind: "team", name: "Acme" },
    });
    const shell = shellWithSettlement([triage, customized]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "imported-notes");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    await screen.findByRole("dialog", { name: "Accept 2 selected changes?" });

    shell.skills = [
      triage,
      {
        ...customized,
        waiting: [
          waitingChange({
            version: "changed-source-v3",
            name: "imported-notes",
            by: bySource("acme/skills"),
            reason: "",
            at: minutesAgo(5),
          }),
        ],
      },
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shell.writes()).toEqual([]);
    expect(within(strip).getByText("1 selected")).toBeTruthy();
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select triage" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select imported-notes" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("auto-closes the bulk confirmation dialog and deselects the changed row when a selected customized skill's shared base advances", async () => {
    const triage = ordinaryChangeSkill(
      "triage",
      "triage-w1",
      "Sort bugs.",
      minutesAgo(60),
    );
    const customized = customizedRepositoryUpdate({
      at: minutesAgo(30),
      owner: { kind: "team", name: "Acme" },
    });
    const shell = shellWithSettlement([triage, customized]);
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "imported-notes");
    await user.click(within(strip).getByRole("button", { name: "Accept" }));
    await screen.findByRole("dialog", { name: "Accept 2 selected changes?" });

    shell.skills = [
      triage,
      {
        ...customized,
        shared: "copy-changed-v2",
        inUse:
          customized.inUse === null
            ? null
            : { ...customized.inUse, version: "copy-changed-v2" },
      },
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shell.writes()).toEqual([]);
    expect(within(strip).getByText("1 selected")).toBeTruthy();
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select triage" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select imported-notes" })
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("deselects a row whose waiting change is replaced before direct bulk Accept and settles only the unchanged row", async () => {
    const alpha = ordinaryChangeSkill(
      "alpha",
      "alpha-w1",
      "Alpha workflow.",
      minutesAgo(60),
    );
    const beta = ordinaryChangeSkill(
      "beta",
      "beta-w1",
      "Beta workflow.",
      minutesAgo(30),
    );
    const shell = shellWithSettlement([alpha, beta]);
    shell.addVersion("alpha-w2", {}, { name: "alpha", gone: true });
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(
      within(strip).getByRole("checkbox", {
        name: "Select all waiting changes",
      }),
    );
    expect(within(strip).getByText("2 selected")).toBeTruthy();

    shell.skills = [
      {
        ...alpha,
        waiting: [
          waitingChange({
            version: "alpha-w2",
            name: "alpha",
            gone: true,
            reason: "No longer needed.",
            at: minutesAgo(5),
          }),
        ],
      },
      beta,
    ];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
      });
    });

    await waitFor(() =>
      expect(within(strip).getByText("1 selected")).toBeTruthy(),
    );
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select alpha" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(strip)
        .getByRole("checkbox", { name: "Select beta" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    await user.click(within(strip).getByRole("button", { name: "Accept" }));

    await waitFor(() => expect(shell.writes()).toHaveLength(1));
    expect(shell.writes()).toEqual([
      {
        kind: "reconcile",
        skillId: "beta",
        base: "beta-v1",
        replaced: ["beta-w1"],
        result: { version: "beta-w1" },
        reason: "Accepted",
        mode: null,
      },
    ]);
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "beta", false)).toBeNull(),
    );
    expect(needsApprovalRowButton(strip, "alpha", false)).toBeTruthy();
  });

  it("keeps competing Accept and Decline disabled until the comparison redraws against a newer shared version", async () => {
    const competing = competingImportedSkill({ reviewer: true });
    const shell = shellWithSettlement([competing]);
    shell.addVersion(
      "copy-review-ours-v2",
      { "SKILL.md": "Updated team text for copy-review.\n" },
      { name: "review-rules" },
    );
    const { harness } = mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await screen.findByRole("region", { name: "Needs approval" });

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    await within(dialog).findByTestId("diff-patch");
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Accept Release bot's" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    const releaseDraw = holdDrawing();
    try {
      shell.skills = [
        {
          ...competing,
          shared: "copy-review-ours-v2",
          inUse:
            competing.inUse === null
              ? null
              : { ...competing.inUse, version: "copy-review-ours-v2" },
        },
      ];
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        });
      });

      await waitFor(() =>
        expect(within(dialog).getByTestId("diff-patch").textContent).toContain(
          "Updated team text for copy-review.",
        ),
      );
      expect(
        within(dialog)
          .getByRole("button", { name: "Accept Release bot's" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        within(dialog)
          .getByRole("button", { name: "Decline both" })
          .hasAttribute("disabled"),
      ).toBe(true);

      act(() => releaseDraw());
      await waitFor(() => {
        expect(
          within(dialog)
            .getByRole("button", { name: "Accept Release bot's" })
            .hasAttribute("disabled"),
        ).toBe(false);
        expect(
          within(dialog)
            .getByRole("button", { name: "Decline both" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
    } finally {
      releaseDraw();
    }
  });

  it("draws a known bot's mascot sprite on competing review tabs and falls back to the bot icon for A bot", async () => {
    const knownBot = byBotChat("chat-release", "Release bot", OWN_LOOK);
    const closedBot = byBotChat("chat-closed", null, null);
    const competing = listedSkill({
      skillId: "notes",
      mode: "supervised",
      shared: "notes-v1",
      inUse: {
        version: "notes-v1",
        name: "notes",
        description: "Team notes.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(120),
      },
      waiting: [
        waitingChange({
          version: "notes-known-w1",
          name: "notes",
          by: knownBot,
          at: minutesAgo(20),
        }),
        waitingChange({
          version: "notes-closed-w2",
          name: "notes",
          by: closedBot,
          at: minutesAgo(35),
        }),
      ],
    });
    const shell = shellWithSettlement([competing]);
    shell.addVersion(
      "notes-v1",
      { "SKILL.md": "Current\n" },
      { name: "notes" },
    );
    shell.addVersion(
      "notes-known-w1",
      { "SKILL.md": "Known bot edit\n" },
      { name: "notes" },
    );
    shell.addVersion(
      "notes-closed-w2",
      { "SKILL.md": "Closed bot edit\n" },
      { name: "notes" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(needsApprovalRowButton(strip, "notes", false));
    const dialog = await screen.findByRole("dialog", { name: "notes" });

    const knownTab = within(dialog).getByRole("tab", { name: /Release bot/ });
    expect(spriteIn(knownTab, "chat-release")).toBe(
      mascotMarkup("chat-release", OWN_LOOK, 12),
    );
    expect(knownTab.querySelector(".lucide-bot")).toBeNull();

    const closedTab = within(dialog).getByRole("tab", { name: /A bot/ });
    expect(closedTab.querySelector(".lucide-bot")).not.toBeNull();
    expect(markCounts(closedTab)).toEqual(NO_MARK);
  });

  it("pins reviewed competing versions so Decline both omits an unseen replacement proposal, while tabbing to it includes it on Accept", async () => {
    async function mountAndReplaceInactiveTab(): Promise<{
      readonly shell: SkillStoreShell;
      readonly user: UserEvent;
      readonly dialog: HTMLElement;
    }> {
      const competing = competingImportedSkill({ reviewer: true });
      const shell = shellWithSettlement([competing]);
      shell.addVersion(
        "review-source-w3",
        { "SKILL.md": "Proposed review-source-w3 for copy-review.\n" },
        { name: "review-rules" },
      );
      const { harness } = mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const strip = await screen.findByRole("region", {
        name: "Needs approval",
      });

      await user.click(needsApprovalRowButton(strip, "review-rules", false));
      const dialog = await screen.findByRole("dialog", {
        name: "review-rules",
      });
      await waitFor(() => {
        expect(
          within(dialog)
            .getByRole("button", { name: "Decline both" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });

      shell.skills = [
        {
          ...competing,
          waiting: [
            competing.waiting[0],
            waitingChange({
              version: "review-source-w3",
              name: "review-rules",
              by: bySource("acme/skills"),
              reason: "",
              at: minutesAgo(30),
            }),
          ],
        },
      ];
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
        });
      });
      await waitFor(() => {
        expect(
          within(dialog).getByRole("tab", { name: /acme\/skills.*30m/ }),
        ).toBeTruthy();
      });

      return { shell, user, dialog };
    }

    const first = await mountAndReplaceInactiveTab();
    await first.user.click(
      within(first.dialog).getByRole("button", { name: "Decline both" }),
    );
    await waitFor(() => {
      expect(first.shell.writes()).toEqual([
        expect.objectContaining({
          kind: "reconcile",
          skillId: "copy-review",
          replaced: ["review-agent-w1", "review-source-w2"],
          reason: "Declined",
        }),
      ]);
    });
    unmountSkillsPage();

    const second = await mountAndReplaceInactiveTab();
    await second.user.click(
      within(second.dialog).getByRole("tab", { name: /acme\/skills/ }),
    );
    await waitFor(() => {
      expect(
        within(second.dialog)
          .getByRole("button", { name: "Accept acme/skills's" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    await second.user.click(
      within(second.dialog).getByRole("button", {
        name: "Accept acme/skills's",
      }),
    );
    await waitFor(() => {
      expect(second.shell.writes()).toEqual([
        expect.objectContaining({
          kind: "reconcile",
          skillId: "copy-review",
          replaced: ["review-agent-w1", "review-source-w3"],
          result: { version: "review-source-w3" },
          reason: "Accepted",
        }),
      ]);
    });
  });
});
