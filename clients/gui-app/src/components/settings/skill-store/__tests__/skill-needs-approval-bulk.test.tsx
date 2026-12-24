import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  bySource,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  WHOLE_ENVIRONMENT,
  byBot,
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
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  openNeedsApproval,
} from "./skill-store-test-support";
import {
  SELECTED_COUNT,
  importedFrom,
  newSkillProposal,
  ordinaryChangeSkill,
  customizedRepositoryUpdate,
  competingImportedSkill,
  shellWithSettlement,
  tickSkill,
} from "./skill-needs-approval-test-support";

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

describe("Needs approval rows and Variation A header", () => {
  it("renders one row per skill across all change kinds, Customized badge, description, reach and newest age", async () => {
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

    const strip = await openNeedsApproval();
    // 6 skills waiting across 7 raw versions: one row per skill.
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
    const strip = await openNeedsApproval();

    // 0 ticked: no title or count, select-all first, then disabled Decline/Accept and active Review with an agent.
    const selectAll = within(strip).getByRole("checkbox", {
      name: "Select all waiting changes",
    });
    expect(selectAll.getAttribute("aria-checked")).toBe("false");
    expect(within(strip).queryByText("Needs approval")).toBeNull();
    expect(within(strip).queryByText(/^3( waiting)?$/)).toBeNull();
    expect(within(strip).queryByText(SELECTED_COUNT)).toBeNull();
    const headerControls = [
      selectAll,
      within(strip).getByRole("button", { name: "Decline" }),
      within(strip).getByRole("button", { name: "Accept" }),
      within(strip).getByRole("button", { name: "Review with an agent" }),
    ];
    for (const [index, control] of headerControls.slice(1).entries()) {
      expect(
        headerControls[index].compareDocumentPosition(control) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
    }
    expect(
      within(strip)
        .getByRole("button", { name: "Decline" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      within(strip)
        .getByRole("button", { name: "Accept" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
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
    // The box's fill follows this state.
    expect(mixedHeader.getAttribute("data-state")).toBe("indeterminate");
    expect(mixedHeader.querySelector("svg.lucide-minus")).toBeTruthy();
    expect(within(strip).getByText("1 selected")).toBeTruthy();
    expect(
      within(strip)
        .getByRole("button", { name: "Decline" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(
      within(strip)
        .getByRole("button", { name: "Accept" })
        .getAttribute("aria-disabled"),
    ).toBeNull();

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
    expect(within(strip).queryByText(SELECTED_COUNT)).toBeNull();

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
    expect(within(strip).queryByText(SELECTED_COUNT)).toBeNull();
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

    const strip = await openNeedsApproval();
    expect(within(strip).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(strip).queryByRole("button", { name: "Accept" })).toBeNull();
    expect(within(strip).queryByRole("button", { name: "Decline" })).toBeNull();
    expect(
      within(strip).queryByRole("button", { name: "Review with an agent" }),
    ).toBeNull();
    expect(within(strip).getByText("An admin decides.")).toBeTruthy();
  });
});

describe("Needs approval bulk Accept and Decline", () => {
  it("keeps the keyboard on the box for all as it ticks and unticks them", async () => {
    const shell = shellWithSettlement([
      ordinaryChangeSkill("triage", "triage-w1", "Sort bugs.", minutesAgo(60)),
      ordinaryChangeSkill("notes", "notes-w1", "Keep notes.", minutesAgo(90)),
    ]);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();
    const box = (name: string) => within(strip).getByRole("checkbox", { name });
    act(() => box("Select all waiting changes").focus());

    await user.keyboard(" ");
    expect(document.activeElement).toBe(box("Clear selection"));

    await user.keyboard(" ");
    expect(document.activeElement).toBe(box("Select all waiting changes"));
  });

  it.each(["Accept", "Decline"])(
    "keeps the keyboard on %s once it has settled, and hands it to the Needs approval tab when nothing is left",
    async (choice) => {
      const shell = shellWithSettlement([
        ordinaryChangeSkill(
          "triage",
          "triage-w1",
          "Sort bugs.",
          minutesAgo(60),
        ),
        ordinaryChangeSkill("notes", "notes-w1", "Keep notes.", minutesAgo(90)),
      ]);
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();
      const strip = await openNeedsApproval();
      const button = within(strip).getByRole("button", { name: choice });

      await tickSkill(user, strip, "triage");
      act(() => button.focus());
      await user.keyboard("{Enter}");

      // Nothing is ticked now; a `disabled` button would drop the focus here.
      await waitFor(() => {
        expect(
          within(strip).queryByRole("checkbox", { name: "Select triage" }),
        ).toBeNull();
      });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(button);

      await waitFor(() => {
        expect(
          within(strip)
            .getByRole("checkbox", { name: "Select notes" })
            .hasAttribute("disabled"),
        ).toBe(false);
      });
      await tickSkill(user, strip, "notes");
      act(() => button.focus());
      await user.keyboard("{Enter}");

      await waitFor(() => {
        expect(
          screen.queryByRole("region", { name: "Needs approval" }),
        ).toBeNull();
      });
      expect(document.activeElement).toBe(
        screen.getByRole("tab", { name: /^Needs approval/ }),
      );
      expect(shell.writes().map((write) => write.skillId)).toEqual([
        "triage",
        "notes",
      ]);
    },
  );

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    expect(within(strip).queryByText(SELECTED_COUNT)).toBeNull();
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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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

    // Add an ordinary row -> Also declining + Decline all 3 settles every waiting version.
    await tickSkill(user, strip, "triage");
    await user.click(within(strip).getByRole("button", { name: "Decline" }));
    const bothConfirm = await screen.findByRole("dialog", {
      name: "Decline selected changes?",
    });
    expect(
      within(bothConfirm).getByText("Also declining: triage (change)."),
    ).toBeTruthy();
    await user.click(
      within(bothConfirm).getByRole("button", { name: "Decline all 3" }),
    );

    await findNotice("Declined 3 changes.");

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
    const strip = await openNeedsApproval();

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
