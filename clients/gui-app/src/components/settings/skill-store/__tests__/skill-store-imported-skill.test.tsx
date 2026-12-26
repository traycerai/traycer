import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  branchSkillSource,
  importedSkill,
  pinnedSkillSource,
} from "./skill-repository-import-test-support";
import {
  SkillStoreShell,
  answered,
  byBot,
  byPerson,
  bySource,
  cellsOf,
  chooseMode,
  diffLines,
  findListRow,
  findNotice,
  historyVersion,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  needsApprovalRowOf,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  openNeedsApproval,
  selectionBar,
} from "./skill-store-test-support";

const personalHost = vi.hoisted(() => ({ hosts: [] as HostScopeOption[] }));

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

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  personalHost.hosts = [];
  window.localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  unmountSkillsPage();
  __resetTabNavigationControllerForTesting();
  personalHost.hosts = [];
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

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

describe("imported skill mode transitions and history restore confirmations", () => {
  it("asks Take acme/skills's version again? when switching a Customized imported skill back to Auto-update, and switches an untouched one immediately", async () => {
    const customizedSkill = importedSkill({
      skillId: "imp-custom",
      name: "custom-deploy",
      version: "ours-v2",
      mode: "supervised",
      customized: true,
      source: branchSkillSource("src-v1"),
      waiting: [],
    });
    const untouchedSkill = importedSkill({
      skillId: "imp-clean",
      name: "clean-deploy",
      version: "src-v1",
      mode: "supervised",
      customized: false,
      source: branchSkillSource("src-v1"),
      waiting: [],
    });
    const shell = new SkillStoreShell();
    shell.skills = [customizedSkill, untouchedSkill];
    shell.addVersion(
      "ours-v2",
      { "SKILL.md": "# Customized deploy\n" },
      { name: "custom-deploy" },
    );
    shell.addVersion(
      "src-v1",
      { "SKILL.md": "# Source deploy\n" },
      { name: "clean-deploy" },
    );
    shell.onWrite = (operation) => {
      const skillId = String(operation.skillId);
      shell.skills = shell.skills.map((skill) =>
        skill.skillId === skillId
          ? { ...skill, mode: "auto_update", customized: false }
          : skill,
      );
      return answered({
        outcome: "mode_set",
        skillId,
        mode: "auto_update",
        resetFromCustomized: skillId === "imp-custom",
        held: [],
        released: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await user.click(await findListRow("custom-deploy"));
    const customDialog = await screen.findByRole("dialog", {
      name: "custom-deploy",
    });
    await chooseMode(user, customDialog, "Mode", "Auto-update");

    const confirmDialog = await screen.findByRole("dialog", {
      name: "Take acme/skills's version again?",
    });
    expect(
      within(confirmDialog).getByText(
        "Agents will use the latest version from acme/skills, replacing your team's edits. Your earlier version stays in History if you want to restore it.",
      ),
    ).toBeTruthy();
    await user.click(
      within(confirmDialog).getByRole("button", { name: "Cancel" }),
    );
    expect(shell.writes()).toEqual([]);

    await chooseMode(user, customDialog, "Mode", "Auto-update");
    const confirmAgain = await screen.findByRole("dialog", {
      name: "Take acme/skills's version again?",
    });
    await user.click(
      within(confirmAgain).getByRole("button", { name: "Auto-update" }),
    );
    await findNotice(
      "Set to Auto-update. The edits made here stay in History.",
    );
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "imp-custom",
        mode: "auto_update",
        reason: "Set to Auto-update",
      },
    ]);

    await user.click(
      within(customDialog).getByRole("button", { name: "Close" }),
    );

    await user.click(await findListRow("clean-deploy"));
    const cleanDialog = await screen.findByRole("dialog", {
      name: "clean-deploy",
    });
    await chooseMode(user, cleanDialog, "Mode", "Auto-update");

    expect(
      screen.queryByRole("dialog", {
        name: "Take acme/skills's version again?",
      }),
    ).toBeNull();
    await waitFor(() => {
      expect(shell.writes()).toHaveLength(2);
    });
    expect(shell.writes()[1]).toEqual({
      kind: "set_mode",
      skillId: "imp-clean",
      mode: "auto_update",
      reason: "Set to Auto-update",
    });
  });

  it("asks Restore this version? before restoring a customized history version onto a following skill", async () => {
    const skill = importedSkill({
      skillId: "imp-history",
      name: "deploy-flow",
      version: "src-v2",
      mode: "auto_update",
      customized: false,
      source: branchSkillSource("src-v2"),
      waiting: [],
    });
    const shell = new SkillStoreShell();
    shell.skills = [skill];
    shell.histories.set("imp-history", [
      historyVersion({
        version: "custom-v1",
        by: byPerson("Dana"),
        reason: "Edited deploy steps",
        at: minutesAgo(120),
        customized: true,
      }),
      historyVersion({
        version: "src-v2",
        by: bySource("acme/skills"),
        reason: "Set to Auto-update",
        at: minutesAgo(30),
        customized: false,
      }),
    ]);
    shell.addVersion(
      "custom-v1",
      { "SKILL.md": "Our customized steps.\n" },
      { name: "deploy-flow" },
    );
    shell.addVersion(
      "src-v2",
      { "SKILL.md": "Upstream steps.\n" },
      { name: "deploy-flow" },
    );
    shell.onWrite = () =>
      answered({ outcome: "live", skillId: "imp-history", version: "v3" });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await user.click(await findListRow("deploy-flow"));
    const dialog = await screen.findByRole("dialog", { name: "deploy-flow" });
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", {
        name: /Edited deploy steps/,
      }),
    );

    const restoreButton = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    await user.click(restoreButton);

    const confirm = await screen.findByRole("dialog", {
      name: "Restore this version?",
    });
    expect(
      within(confirm).getByText(
        "Agents will use these edits again, and this skill will move to Supervised so future changes wait for approval.",
      ),
    ).toBeTruthy();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(shell.writes()).toEqual([]);

    await user.click(restoreButton);
    const confirmAgain = await screen.findByRole("dialog", {
      name: "Restore this version?",
    });
    await user.click(
      within(confirmAgain).getByRole("button", { name: "Restore" }),
    );

    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "imp-history",
        base: "src-v2",
        version: "custom-v1",
        reason: "Restored",
      },
    ]);
  });

  it("restores a reach-only (customized: false) History version onto a following skill without moves-to-Supervised confirmation", async () => {
    reachPersonalComputer();
    const skill = importedSkill({
      skillId: "imp-reach-history",
      name: "deploy-flow",
      version: "src-v2",
      mode: "auto_update",
      customized: false,
      source: branchSkillSource("src-v2"),
      waiting: [],
    });
    const shell = new SkillStoreShell();
    shell.skills = [skill];
    shell.histories.set("imp-reach-history", [
      historyVersion({
        version: "reach-v1",
        by: byPerson("Dana"),
        reason: "Changed who gets it",
        at: minutesAgo(120),
        customized: false,
      }),
      historyVersion({
        version: "src-v2",
        by: bySource("acme/skills"),
        reason: "Updated from acme/skills",
        at: minutesAgo(30),
        customized: false,
      }),
    ]);
    shell.addVersion(
      "reach-v1",
      { "SKILL.md": "Upstream steps.\n" },
      { name: "deploy-flow" },
    );
    shell.addVersion(
      "src-v2",
      { "SKILL.md": "Upstream steps.\n" },
      { name: "deploy-flow" },
    );
    shell.onWrite = () =>
      answered({
        outcome: "live",
        skillId: "imp-reach-history",
        version: "v3",
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    await user.click(await findListRow("deploy-flow"));
    const dialog = await screen.findByRole("dialog", { name: "deploy-flow" });
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await user.click(
      await within(dialog).findByRole("button", {
        name: /Changed who gets it/,
      }),
    );

    const restoreButton = await within(dialog).findByRole("button", {
      name: "Restore this version",
    });
    await user.click(restoreButton);

    expect(
      screen.queryByRole("dialog", { name: "Restore this version?" }),
    ).toBeNull();
    await findNotice("Restored");
    expect(shell.writes()).toEqual([
      {
        kind: "restore",
        skillId: "imp-reach-history",
        base: "src-v2",
        version: "reach-v1",
        reason: "Restored",
      },
    ]);
  });
});

describe("SkillChangeReviewDialog for repository updates and competing changes", () => {
  it.each(["supervised", "self_evolving"] as const)(
    "shows 2 choices (Decline, Accept) and no compare toggle for an uncustomized source update on a %s skill, and takes it in one step",
    async (mode) => {
      reachPersonalComputer();
      const update = waitingChange({
        version: "upstream-v2",
        name: "deploy-checks",
        by: bySource("acme/skills"),
        reason: "",
        at: minutesAgo(15),
        sourceCommitSha: "fedcba9876543210fedcba9876543210fedcba98",
      });
      const shell = new SkillStoreShell();
      shell.skills = [
        importedSkill({
          skillId: "imp-clean",
          name: "deploy-checks",
          version: "src-v1",
          mode,
          customized: false,
          source: branchSkillSource("src-v1"),
          waiting: [update],
        }),
      ];
      shell.addVersion(
        "src-v1",
        { "SKILL.md": "old upstream line\n" },
        { name: "deploy-checks" },
      );
      shell.addVersion(
        "upstream-v2",
        { "SKILL.md": "new upstream line\n" },
        { name: "deploy-checks" },
      );
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const strip = await openNeedsApproval();
      await user.click(needsApprovalRowButton(strip, "deploy-checks", false));
      const review = await screen.findByRole("dialog", {
        name: "deploy-checks",
      });

      expect(within(review).getByText(/Update from acme\/skills/)).toBeTruthy();
      await waitFor(() => {
        expect(diffLines()).toEqual({
          removed: ["old upstream line"],
          added: ["new upstream line"],
        });
      });
      expect(
        within(review).getByRole("button", { name: "Decline" }),
      ).toBeTruthy();
      expect(
        within(review).getByRole("button", { name: "Accept" }),
      ).toBeTruthy();
      expect(
        within(review).queryByRole("group", { name: "Compare" }),
      ).toBeNull();
      expect(
        within(review).queryByRole("button", { name: "Merge with an agent" }),
      ).toBeNull();
      expect(
        within(review).queryByRole("button", { name: "Take theirs" }),
      ).toBeNull();
      // The update is not in use anywhere until it is taken.
      expect(within(review).queryByText(/Already in use/)).toBeNull();

      const accept = within(review).getByRole("button", { name: "Accept" });
      await waitFor(() => expect(accept.hasAttribute("disabled")).toBe(false));
      await user.click(accept);
      await waitFor(() => {
        expect(shell.writes()).toEqual([
          {
            kind: "reconcile",
            skillId: "imp-clean",
            base: "src-v1",
            replaced: ["upstream-v2"],
            result: { version: "upstream-v2" },
            reason: "Accepted",
            mode: null,
          },
        ]);
      });
    },
  );

  it.each([
    { mode: "auto_update", warns: true },
    { mode: "supervised", warns: false },
  ] as const)(
    "tells the reviewer that accepting a bot's change moves the skill to Supervised only on a skill that is $mode",
    async ({ mode, warns }) => {
      const change = waitingChange({
        version: "agent-v2",
        name: "deploy-checks",
        by: byBot("Scribe"),
        changes: { text: true, places: false },
      });
      const shell = new SkillStoreShell();
      shell.skills = [
        importedSkill({
          skillId: "imp-clean",
          name: "deploy-checks",
          version: "src-v1",
          mode,
          customized: false,
          source: branchSkillSource("src-v1"),
          waiting: [change],
        }),
      ];
      shell.addVersion(
        "src-v1",
        { "SKILL.md": "upstream line\n" },
        { name: "deploy-checks" },
      );
      shell.addVersion(
        "agent-v2",
        { "SKILL.md": "agent line\n" },
        { name: "deploy-checks" },
      );
      mountSkillsPage(shell, "team", "admin");
      const user = userEvent.setup();

      const strip = await openNeedsApproval();
      await user.click(needsApprovalRowButton(strip, "deploy-checks", false));
      const review = await screen.findByRole("dialog", {
        name: "deploy-checks",
      });
      await waitFor(() => {
        expect(diffLines().added).toEqual(["agent line"]);
      });

      expect(
        within(review).queryByText(
          "Accepting moves this skill to Supervised so future changes wait for approval.",
        ) !== null,
      ).toBe(warns);
    },
  );

  it("shows 3 choices and the Against yours / Their changes toggle for a customized source update", async () => {
    reachPersonalComputer();
    const update = waitingChange({
      version: "upstream-v2",
      name: "deploy-checks",
      by: bySource("acme/skills"),
      reason: "",
      at: minutesAgo(15),
    });
    const shell = new SkillStoreShell();
    shell.skills = [
      importedSkill({
        skillId: "imp-custom",
        name: "deploy-checks",
        version: "ours-v1",
        mode: "supervised",
        customized: true,
        source: branchSkillSource("settled-v0"),
        waiting: [update],
      }),
    ];
    shell.addVersion(
      "settled-v0",
      { "SKILL.md": "original upstream line\n" },
      { name: "deploy-checks" },
    );
    shell.addVersion(
      "ours-v1",
      { "SKILL.md": "our local edit\n" },
      { name: "deploy-checks" },
    );
    shell.addVersion(
      "upstream-v2",
      { "SKILL.md": "updated upstream line\n" },
      { name: "deploy-checks" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    await user.click(needsApprovalRowButton(strip, "deploy-checks", false));
    const review = await screen.findByRole("dialog", { name: "deploy-checks" });

    expect(
      within(review).getByRole("button", { name: "Keep yours" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Merge with an agent" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Take theirs" }),
    ).toBeTruthy();

    const compare = within(review).getByRole("group", { name: "Compare" });
    const againstYours = within(compare).getByRole("button", {
      name: "Against yours",
    });
    const theirChanges = within(compare).getByRole("button", {
      name: "Their changes",
    });
    expect(againstYours.getAttribute("aria-pressed")).toBe("true");
    expect(theirChanges.getAttribute("aria-pressed")).toBe("false");
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["our local edit"],
        added: ["updated upstream line"],
      });
    });

    await user.click(theirChanges);
    expect(theirChanges.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["original upstream line"],
        added: ["updated upstream line"],
      });
    });

    const merge = within(review).getByRole("button", {
      name: "Merge with an agent",
    });
    await waitFor(() => {
      expect(merge.hasAttribute("disabled")).toBe(false);
    });
    await user.click(merge);

    await waitFor(() => {
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    });
    expect(useLandingDraftStore.getState().drafts.at(0)?.content).toMatchObject(
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "acme/skills updated deploy-checks, which we changed. Merge acme/skills's update into ours and show me the result before you save it.",
              },
            ],
          },
        ],
      },
    );
  });

  it("asks before a bulk accept replaces a customized repository skill's edits, naming the repository", async () => {
    const update = waitingChange({
      version: "upstream-v2",
      name: "deploy-checks",
      by: bySource("acme/skills"),
      reason: "",
      at: minutesAgo(15),
    });
    const shell = new SkillStoreShell();
    shell.skills = [
      importedSkill({
        skillId: "imp-custom",
        name: "deploy-checks",
        version: "ours-v1",
        mode: "supervised",
        customized: true,
        source: branchSkillSource("settled-v0"),
        waiting: [update],
      }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    const updateRow = needsApprovalRowOf(strip, "deploy-checks");
    expect(cellsOf(updateRow)).toContain("acme/skills");
    await user.click(
      within(strip).getByRole("checkbox", { name: "Select deploy-checks" }),
    );
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Accept" }),
    );

    const confirm = await screen.findByRole("dialog", {
      name: "Accept 1 selected change?",
    });
    expect(
      within(confirm).getByText(
        "Accepting replaces your team's edits with acme/skills's version.",
      ),
    ).toBeTruthy();
    expect(
      within(confirm).getByRole("button", { name: "Replace & accept" }),
    ).toBeTruthy();
    expect(shell.writes()).toEqual([]);
  });

  it("collapses competing agent and upstream changes into one 2 changes row in Needs approval and switches between tabs in the review dialog", async () => {
    reachPersonalComputer();
    const agentProposal = waitingChange({
      version: "agent-v2",
      name: "deploy-checks",
      by: byBot("Scribe"),
      reason: "Added canary step.",
      at: minutesAgo(30),
    });
    const upstreamUpdate = waitingChange({
      version: "upstream-v2",
      name: "deploy-checks",
      by: bySource("acme/skills"),
      reason: "",
      at: minutesAgo(10),
    });
    const shell = new SkillStoreShell();
    shell.skills = [
      importedSkill({
        skillId: "imp-competing",
        name: "deploy-checks",
        version: "ours-v1",
        mode: "supervised",
        customized: true,
        source: branchSkillSource("settled-v0"),
        waiting: [agentProposal, upstreamUpdate],
      }),
    ];
    shell.addVersion(
      "settled-v0",
      { "SKILL.md": "settled upstream\n" },
      { name: "deploy-checks" },
    );
    shell.addVersion(
      "ours-v1",
      { "SKILL.md": "our version\n" },
      { name: "deploy-checks" },
    );
    shell.addVersion(
      "agent-v2",
      { "SKILL.md": "agent canary step\n" },
      { name: "deploy-checks" },
    );
    shell.addVersion(
      "upstream-v2",
      { "SKILL.md": "upstream release step\n" },
      { name: "deploy-checks" },
    );
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    expect(within(strip).getByText("2 changes")).toBeTruthy();
    expect(needsApprovalRowButtons(strip, false)).toHaveLength(1);

    await user.click(needsApprovalRowButton(strip, "deploy-checks", false));
    const review = await screen.findByRole("dialog", { name: "deploy-checks" });
    expect(within(review).getByText("2 changes waiting")).toBeTruthy();
    expect(
      within(review).getByText("Accepting one drops the other."),
    ).toBeTruthy();
    expect(within(review).queryByText(/Either choice drops/)).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Next change" }),
    ).toBeNull();

    const tablist = within(review).getByRole("tablist", {
      name: "Waiting proposals",
    });
    const sourceTab = within(tablist).getByRole("tab", {
      name: /acme\/skills/,
    });
    const scribeTab = within(tablist).getByRole("tab", { name: /Scribe/ });
    // The newest waiting change opens first.
    expect(sourceTab.getAttribute("aria-selected")).toBe("true");
    expect(scribeTab.getAttribute("aria-selected")).toBe("false");
    expect(
      within(review).getByRole("button", { name: "Decline both" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Merge with an agent" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Accept acme/skills's" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["our version"],
        added: ["upstream release step"],
      });
    });

    await user.click(scribeTab);
    expect(scribeTab.getAttribute("aria-selected")).toBe("true");
    expect(sourceTab.getAttribute("aria-selected")).toBe("false");
    expect(within(review).getByText("Added canary step.")).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Decline both" }),
    ).toBeTruthy();
    expect(
      within(review).getByRole("button", { name: "Accept Scribe's" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(diffLines()).toEqual({
        removed: ["our version"],
        added: ["agent canary step"],
      });
    });
  });

  it("keeps a pinned customized import's From badge and Edited here tooltip in Needs approval and the competing review header", async () => {
    const scribeProposal = waitingChange({
      version: "scribe-v2",
      name: "deploy-checks",
      by: byBot("Scribe"),
      reason: "Added canary step.",
      at: minutesAgo(30),
    });
    const reviewerProposal = waitingChange({
      version: "reviewer-v2",
      name: "deploy-checks",
      by: byBot("Reviewer"),
      reason: "Added rollback step.",
      at: minutesAgo(10),
    });
    const shell = new SkillStoreShell();
    shell.skills = [
      importedSkill({
        skillId: "imp-pinned-custom",
        name: "deploy-checks",
        version: "ours-v1",
        mode: "supervised",
        customized: true,
        source: pinnedSkillSource("settled-v0"),
        waiting: [scribeProposal, reviewerProposal],
      }),
    ];
    const versions = ["settled-v0", "ours-v1", "scribe-v2", "reviewer-v2"];
    for (const version of versions) {
      shell.addVersion(
        version,
        { "SKILL.md": `${version} wording\n` },
        { name: "deploy-checks" },
      );
    }
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await openNeedsApproval();
    const row = needsApprovalRowOf(strip, "deploy-checks");
    expect(await tooltipOf(within(row).getByText("Customized"))).toBe(
      "Edited here.",
    );

    await user.click(row);
    const review = await screen.findByRole("dialog", { name: "deploy-checks" });
    expect(await tooltipOf(within(review).getByText("From acme/skills"))).toBe(
      "Taken at commit 1234567. It will not update.",
    );
    expect(await tooltipOf(within(review).getByText("Customized"))).toBe(
      "Edited here.",
    );
  });
});
