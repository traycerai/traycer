import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { OpenLink } from "@/lib/links/open-link";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  GITHUB_AUTHORIZE_URL,
  committedInstall,
  githubAccount,
  githubRow,
  githubStartAnswer,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  SkillStoreShell,
  SIGNED_IN_USER,
  WHOLE_ENVIRONMENT,
  answered,
  byBot,
  byPerson,
  bySource,
  chooseMode,
  diffLines,
  dropFiles,
  findListRow,
  findNotice,
  historyVersion,
  labeledModeSelectOf,
  listedSkill,
  minutesAgo,
  modeSelectOf,
  modeTooltipTriggerOf,
  modeValue,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type SkillSourceRef,
} from "./skill-store-test-support";

const linkOpen = vi.hoisted(() => ({
  openLink: vi.fn<OpenLink>(() => Promise.resolve()),
}));
const personalHost = vi.hoisted(() => ({ hosts: [] as HostScopeOption[] }));

// The spinner has no accessible name; a marker lets the cases see which control shows it.
vi.mock("@/components/ui/agent-spinning-dots", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ui/agent-spinning-dots")
  >()),
  MutedAgentSpinner: () => <span data-testid="pending-spinner" />,
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => linkOpen.openLink,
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

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  linkOpen.openLink.mockClear();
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

const BRANCH_COMMIT = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const PINNED_COMMIT = "1234567890abcdef1234567890abcdef12345678";

const BRANCH_SCAN_SOURCE = {
  label: "acme/skills",
  owner: "acme",
  repo: "skills",
  refKind: "branch" as const,
  ref: "main",
  commitSha: BRANCH_COMMIT,
  subpath: "",
};

const PINNED_SCAN_SOURCE = {
  label: "acme/skills",
  owner: "acme",
  repo: "skills",
  refKind: "pinned" as const,
  ref: PINNED_COMMIT,
  commitSha: PINNED_COMMIT,
  subpath: "",
};

function branchSkillSource(settled: string): SkillSourceRef {
  return {
    label: "acme/skills",
    refKind: "branch",
    ref: "main",
    commitSha: BRANCH_COMMIT,
    subpath: "",
    settled,
  };
}

function pinnedSkillSource(settled: string): SkillSourceRef {
  return {
    label: "acme/skills",
    refKind: "pinned",
    ref: PINNED_COMMIT,
    commitSha: PINNED_COMMIT,
    subpath: "",
    settled,
  };
}

function importedSkill(fields: {
  readonly skillId: string;
  readonly name: string;
  readonly version: string;
  readonly mode: "follows" | "self_evolving" | "frozen";
  readonly customized: boolean;
  readonly source: SkillSourceRef;
  readonly waiting: ListedSkill["waiting"];
}): ListedSkill {
  return listedSkill({
    skillId: fields.skillId,
    frozen: fields.mode !== "self_evolving",
    mode: fields.mode,
    customized: fields.customized,
    source: fields.source,
    shared: fields.version,
    inUse: {
      version: fields.version,
      name: fields.name,
      description: `Instructions for ${fields.name}.`,
      places: [WHOLE_ENVIRONMENT],
      changedAt: minutesAgo(10),
    },
    waiting: fields.waiting,
  });
}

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

function skillMarkdownFor(name: string): string {
  return `---\nname: ${name}\ndescription: Dropped by hand.\n---\nSteps.\n`;
}

/**
 * A SKILL.md whose bytes arrive only once `release` is called, so a test
 * decides when its read ends relative to what the person does next. `read` is
 * what the dialog awaits for those bytes.
 */
function slowSkillFile(name: string): {
  readonly file: File;
  readonly release: () => void;
  readonly read: Promise<ArrayBufferLike>;
} {
  const markdown = skillMarkdownFor(name);
  const file = new File([markdown], "SKILL.md");
  const gate = Promise.withResolvers<void>();
  const bytes = new TextEncoder().encode(markdown);
  const read = gate.promise.then(() => bytes.buffer);
  Object.defineProperty(file, "arrayBuffer", { value: () => read });
  return {
    file,
    read,
    release: () => {
      gate.resolve();
    },
  };
}

const SCANNED_DEPLOY_CHECKS = {
  outcome: "ok",
  source: BRANCH_SCAN_SOURCE,
  truncated: false,
  skills: [
    {
      name: "deploy-checks",
      description: "Check deploy steps.",
      path: "skills/deploy-checks",
      alreadyHere: false,
      reserved: false,
    },
  ],
};

/** The scanned skill at a zero-based position of a long scan: `skill-01`, … */
function skillAt(index: number) {
  const name = `skill-${String(index + 1).padStart(2, "0")}`;
  return {
    name,
    description: `Instructions for ${name}.`,
    path: `skills/${name}`,
    alreadyHere: false,
    reserved: false,
  };
}

async function openAddSkillDialog(user: UserEvent): Promise<HTMLElement> {
  const button = await screen.findByRole("button", { name: "Add skill" });
  await waitFor(() => {
    expect(button.hasAttribute("disabled")).toBe(false);
  });
  await user.click(button);
  return screen.findByRole("dialog", { name: "Add skill" });
}

async function submitRepoInput(
  user: UserEvent,
  dialog: HTMLElement,
  value: string,
): Promise<void> {
  const input = within(dialog).getByLabelText("From a repository");
  await user.clear(input);
  await user.type(input, value);
  await user.click(within(dialog).getByRole("button", { name: "Find skills" }));
}

describe("Add skill from a repository", () => {
  it("renders the or divider, repository input placeholder, and Find skills button", async () => {
    const shell = new SkillStoreShell();
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const dialog = await openAddSkillDialog(user);

    expect(within(dialog).getByText("or")).toBeTruthy();
    const input = within(dialog).getByLabelText("From a repository");
    expect(input.getAttribute("placeholder")).toBe(
      "owner/repo, or a link to a repository or a folder in it",
    );
    const findButton = within(dialog).getByRole("button", {
      name: "Find skills",
    });
    expect(findButton.hasAttribute("disabled")).toBe(true);

    await user.type(input, "acme/skills");
    expect(findButton.hasAttribute("disabled")).toBe(false);
  });

  it("scans a public branch repo, disables Already here and reserved traycer- skills, presets Applies to and Changes, and highlights all imported rows", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsFrozen = true;
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        skills: [
          {
            name: "deploy-checks",
            description: "Check deploy steps.",
            path: "skills/deploy-checks",
            alreadyHere: false,
            reserved: false,
          },
          {
            name: "pr-checklist",
            description: "Check PR readiness.",
            path: "skills/pr-checklist",
            alreadyHere: false,
            reserved: false,
          },
          {
            name: "existing-notes",
            description: "Already present in Acme.",
            path: "skills/existing-notes",
            alreadyHere: true,
            reserved: false,
          },
          {
            name: "traycer-reserved",
            description: "Uses reserved prefix.",
            path: "skills/traycer-reserved",
            alreadyHere: false,
            reserved: true,
          },
        ],
      });
    shell.onRepositoryImport = () => {
      shell.skills = [
        importedSkill({
          skillId: "imp-deploy",
          name: "deploy-checks",
          version: "imp-deploy-v1",
          mode: "follows",
          customized: false,
          source: branchSkillSource("imp-deploy-v1"),
          waiting: [],
        }),
        importedSkill({
          skillId: "imp-pr",
          name: "pr-checklist",
          version: "imp-pr-v1",
          mode: "follows",
          customized: false,
          source: branchSkillSource("imp-pr-v1"),
          waiting: [],
        }),
      ];
      return answered({
        outcome: "imported",
        skills: [
          {
            skillId: "imp-deploy",
            name: "deploy-checks",
            version: "imp-deploy-v1",
            status: "live",
          },
          {
            skillId: "imp-pr",
            name: "pr-checklist",
            version: "imp-pr-v1",
            status: "live",
          },
        ],
        skipped: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");

    expect(await within(dialog).findByText("deploy-checks")).toBeTruthy();
    const deployBox = within(dialog).getByRole("checkbox", {
      name: "deploy-checks",
    });
    const prBox = within(dialog).getByRole("checkbox", {
      name: "pr-checklist",
    });
    const existingBox = within(dialog).getByRole("checkbox", {
      name: "existing-notes",
    });
    const reservedBox = within(dialog).getByRole("checkbox", {
      name: "traycer-reserved",
    });
    expect(deployBox.getAttribute("aria-checked")).toBe("true");
    expect(deployBox.hasAttribute("disabled")).toBe(false);
    expect(prBox.getAttribute("aria-checked")).toBe("true");
    expect(existingBox.getAttribute("aria-checked")).toBe("false");
    expect(existingBox.hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByText("Already here")).toBeTruthy();
    expect(reservedBox.getAttribute("aria-checked")).toBe("false");
    expect(reservedBox.hasAttribute("disabled")).toBe(true);
    expect(within(dialog).getByText("Reserved name")).toBeTruthy();

    // Applies to defaults to All of Acme, not Everywhere.
    expect(
      within(dialog).getByRole("button", { name: "Applies to All of Acme" }),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Everywhere")).toBeNull();

    // Changes presets from newSkillsFrozen (Frozen) and offers all 3 modes for a branch source.
    const changes = labeledModeSelectOf(dialog, "Changes");
    expect(modeValue(changes)).toBe("Frozen");
    await user.click(changes);
    expect(
      await screen.findByRole("option", { name: /^Follows acme\/skills/ }),
    ).toBeTruthy();
    expect(screen.getByRole("option", { name: /^Self-evolving/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /^Frozen/ })).toBeTruthy();
    await user.click(
      screen.getByRole("option", { name: /^Follows acme\/skills/ }),
    );
    expect(modeValue(labeledModeSelectOf(dialog, "Changes"))).toBe(
      "Follows acme/skills",
    );

    await user.click(
      within(dialog).getByRole("button", { name: "Import 2 skills" }),
    );

    await findNotice("Imported 2 skills.");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull();
    });
    expect(shell.callsTo("repository/import")).toHaveLength(1);
    expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
      source: {
        owner: "acme",
        repo: "skills",
        refKind: "branch",
        ref: "main",
        commitSha: BRANCH_COMMIT,
        subpath: "",
      },
      skillNames: ["deploy-checks", "pr-checklist"],
      appliesTo: { kind: "environment" },
      mode: "follows",
    });
    expect(useJustAddedSkillStore.getState().skillIds).toEqual(
      new Set(["imp-deploy", "imp-pr"]),
    );
    expect(
      (await findListRow("deploy-checks")).className.includes(
        "skill-row-added",
      ),
    ).toBe(true);
    expect(
      (await findListRow("pr-checklist")).className.includes("skill-row-added"),
    ).toBe(true);
  });

  it("shows the pinned commit note and restricts Changes to 2 modes in both the import dialog and the opened skill", async () => {
    const shell = new SkillStoreShell();
    shell.newSkillsFrozen = false;
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: PINNED_SCAN_SOURCE,
        truncated: false,
        skills: [
          {
            name: "pinned-lint",
            description: "Pinned lint rules.",
            path: "skills/pinned-lint",
            alreadyHere: false,
            reserved: false,
          },
        ],
      });
    shell.onRepositoryImport = () => {
      shell.skills = [
        importedSkill({
          skillId: "imp-pinned",
          name: "pinned-lint",
          version: "imp-pinned-v1",
          mode: "self_evolving",
          customized: false,
          source: pinnedSkillSource("imp-pinned-v1"),
          waiting: [],
        }),
      ];
      shell.addVersion(
        "imp-pinned-v1",
        { "SKILL.md": "# Pinned lint\n" },
        { name: "pinned-lint" },
      );
      return answered({
        outcome: "imported",
        skills: [
          {
            skillId: "imp-pinned",
            name: "pinned-lint",
            version: "imp-pinned-v1",
            status: "live",
          },
        ],
        skipped: [],
      });
    };
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(
      user,
      dialog,
      `https://github.com/acme/skills/tree/${PINNED_COMMIT}`,
    );

    expect(
      await within(dialog).findByText(
        "Taken at commit 1234567. It will not update.",
      ),
    ).toBeTruthy();
    const importChanges = labeledModeSelectOf(dialog, "Changes");
    expect(modeValue(importChanges)).toBe("Self-evolving");
    await user.click(importChanges);
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByRole("option", { name: /^Follows/ })).toBeNull();
    expect(screen.getByRole("option", { name: /^Self-evolving/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /^Frozen/ })).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(
      within(dialog).getByRole("button", { name: "Import 1 skill" }),
    );
    await findNotice("Imported 1 skill.");

    await user.click(await findListRow("pinned-lint"));
    const skillDialog = await screen.findByRole("dialog", {
      name: "pinned-lint",
    });
    const detailChanges = modeSelectOf(skillDialog);
    await user.click(detailChanges);
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByRole("option", { name: /^Follows/ })).toBeNull();
  });

  it("shows Connect GitHub for an admin on an unreadable private repository and omits it for a member", async () => {
    const adminShell = new SkillStoreShell();
    adminShell.onRepositoryScan = () =>
      answered({
        outcome: "unreadable",
        owner: "acme",
        repo: "private-skills",
        canConnect: true,
      });
    const { harness } = mountSkillsPage(adminShell, "team", "admin");
    bindSkillViewer(harness);
    harness.cloudResponses.set(
      `GET /api/v3/environments/${adminShell.environmentId}/connector-services`,
      () => ({
        status: 200,
        text: JSON.stringify({ connectors: [githubRow([], false)] }),
      }),
    );
    const user = userEvent.setup();
    const adminDialog = await openAddSkillDialog(user);

    await submitRepoInput(user, adminDialog, "acme/private-skills");

    expect(
      await within(adminDialog).findByText(
        "Traycer can't see this repository. If it is private, connect it.",
      ),
    ).toBeTruthy();
    expect(
      await within(adminDialog).findByRole("button", {
        name: "Connect GitHub",
      }),
    ).toBeTruthy();
    expect(linkOpen.openLink).not.toHaveBeenCalled();

    unmountSkillsPage();

    const memberShell = new SkillStoreShell();
    memberShell.reviewer = false;
    memberShell.onRepositoryScan = () =>
      answered({
        outcome: "unreadable",
        owner: "acme",
        repo: "private-skills",
        canConnect: false,
      });
    mountSkillsPage(memberShell, "team", "editor");
    const memberDialog = await openAddSkillDialog(user);

    await submitRepoInput(user, memberDialog, "acme/private-skills");

    expect(
      await within(memberDialog).findByText(
        "Traycer can't see this repository. If it is private, ask an admin to connect it.",
      ),
    ).toBeTruthy();
    expect(
      within(memberDialog).queryByRole("button", { name: "Connect GitHub" }),
    ).toBeNull();
  });

  it("locks Changes to Frozen with member tooltip and says Sent for approval when a member imports under Frozen", async () => {
    const shell = new SkillStoreShell();
    shell.reviewer = false;
    shell.newSkillsFrozen = true;
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        skills: [
          {
            name: "member-import",
            description: "Proposed by a member.",
            path: "skills/member-import",
            alreadyHere: false,
            reserved: false,
          },
        ],
      });
    shell.onRepositoryImport = () =>
      answered({
        outcome: "imported",
        skills: [
          {
            skillId: "imp-waiting",
            name: "member-import",
            version: "imp-waiting-v1",
            status: "waiting",
          },
        ],
        skipped: [],
      });
    mountSkillsPage(shell, "team", "editor");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");
    await within(dialog).findByText("member-import");

    const changes = labeledModeSelectOf(dialog, "Changes");
    expect(modeValue(changes)).toBe("Frozen");
    expect(changes.hasAttribute("disabled")).toBe(true);
    const tip = modeTooltipTriggerOf(changes);
    if (tip === null) {
      throw new Error("Expected member-only tooltip trigger on Changes.");
    }
    expect(await tooltipOf(tip)).toBe("Only admins change this.");

    await user.click(
      within(dialog).getByRole("button", { name: "Import 1 skill" }),
    );

    await findNotice("Sent for approval");
    expect(shell.callsTo("repository/import")[0]?.body).toMatchObject({
      mode: "frozen",
    });
    expect(useJustAddedSkillStore.getState().skillIds.size).toBe(0);
  });

  it("keeps the scanned repository when a file read that began before Find skills ends after it", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () => answered(SCANNED_DEPLOY_CHECKS);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    const slow = slowSkillFile("dropped-notes");

    dropFiles(dialog, [slow.file]);
    await submitRepoInput(user, dialog, "acme/skills");
    expect(
      await within(dialog).findByRole("checkbox", { name: "deploy-checks" }),
    ).toBeTruthy();

    // Once the bytes arrive the read has only microtasks left, which the
    // macrotask an async act waits for after its callback has run.
    await act(async () => {
      slow.release();
      await slow.read;
    });

    expect(
      within(dialog).getByRole("button", { name: "Import 1 skill" }),
    ).toBeTruthy();
    expect(within(dialog).queryByText("dropped-notes")).toBeNull();
  });

  it("keeps the file dropped after Find skills when the scan ends later", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () => answered(SCANNED_DEPLOY_CHECKS);
    const releaseScan = shell.hold("repository/scan");
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");
    dropFiles(dialog, [
      new File([skillMarkdownFor("dropped-notes")], "SKILL.md"),
    ]);
    expect(await within(dialog).findByText("dropped-notes")).toBeTruthy();

    releaseScan();
    await user.click(within(dialog).getByRole("button", { name: "Replace" }));

    // Find skills is enabled again once the scan has ended. A scan that was
    // kept would have shown its repository here in place of the drop area.
    await waitFor(() => {
      expect(
        within(dialog)
          .getByRole("button", { name: "Find skills" })
          .hasAttribute("disabled"),
      ).toBe(false);
    });
    expect(
      within(dialog).queryByRole("checkbox", { name: "deploy-checks" }),
    ).toBeNull();
  });

  it("selects at most 64 skills of a longer scan and frees a choice once one is deselected", async () => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () =>
      answered({
        outcome: "ok",
        source: BRANCH_SCAN_SOURCE,
        truncated: false,
        skills: Array.from({ length: 65 }, (_, index) => skillAt(index)),
      });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, "acme/skills");

    const first = await within(dialog).findByRole("checkbox", {
      name: "skill-01",
    });
    const last = within(dialog).getByRole("checkbox", { name: "skill-65" });
    const limitNotice =
      "Up to 64 skills can be imported at once. Deselect one to choose another.";
    expect(within(dialog).getByText(limitNotice)).toBeTruthy();
    expect(first.getAttribute("aria-checked")).toBe("true");
    expect(first.hasAttribute("disabled")).toBe(false);
    expect(last.getAttribute("aria-checked")).toBe("false");
    expect(last.hasAttribute("disabled")).toBe(true);

    await user.click(first);

    expect(first.getAttribute("aria-checked")).toBe("false");
    expect(within(dialog).queryByText(limitNotice)).toBeNull();
    expect(last.hasAttribute("disabled")).toBe(false);
    await user.click(last);
    expect(last.getAttribute("aria-checked")).toBe("true");
  });

  it.each([
    {
      name: "empty repository",
      input: "acme/empty-repo",
      answer: { outcome: "empty", source: BRANCH_SCAN_SOURCE },
      message:
        "No skills found here. A skill folder needs a SKILL.md with a name and a description.",
    },
    {
      name: "invalid input",
      input: "not a repo url",
      answer: { outcome: "invalid_input" },
      message: "Enter owner/repo or a GitHub link to a repository or folder.",
    },
    {
      name: "non-GitHub URL",
      input: "https://gitlab.com/acme/skills",
      answer: { outcome: "unsupported_host" },
      message: "Only GitHub repositories are supported right now.",
    },
  ])("shows the inline error for $name", async ({ input, answer, message }) => {
    const shell = new SkillStoreShell();
    shell.onRepositoryScan = () => answered(answer);
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);

    await submitRepoInput(user, dialog, input);

    expect(await within(dialog).findByText(message)).toBeTruthy();
  });
});

describe("imported skill mode transitions and history restore confirmations", () => {
  it("asks Follow acme/skills again? when switching a Customized imported skill back to Follows, and switches an untouched one immediately", async () => {
    const customizedSkill = importedSkill({
      skillId: "imp-custom",
      name: "custom-deploy",
      version: "ours-v2",
      mode: "frozen",
      customized: true,
      source: branchSkillSource("src-v1"),
      waiting: [],
    });
    const untouchedSkill = importedSkill({
      skillId: "imp-clean",
      name: "clean-deploy",
      version: "src-v1",
      mode: "frozen",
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
          ? { ...skill, mode: "follows", customized: false }
          : skill,
      );
      return answered({
        outcome: "mode_set",
        skillId,
        mode: "follows",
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
    await chooseMode(
      user,
      customDialog,
      "Skill setting",
      "Follows acme/skills",
    );

    const confirmDialog = await screen.findByRole("dialog", {
      name: "Follow acme/skills again?",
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

    await chooseMode(
      user,
      customDialog,
      "Skill setting",
      "Follows acme/skills",
    );
    const confirmAgain = await screen.findByRole("dialog", {
      name: "Follow acme/skills again?",
    });
    await user.click(
      within(confirmAgain).getByRole("button", { name: "Follow acme/skills" }),
    );
    await findNotice("Set to Follows acme/skills.");
    expect(shell.writes()).toEqual([
      {
        kind: "set_mode",
        skillId: "imp-custom",
        mode: "follows",
        reason: "Switched to Follows acme/skills",
      },
    ]);

    await user.click(
      within(customDialog).getByRole("button", { name: "Close" }),
    );

    await user.click(await findListRow("clean-deploy"));
    const cleanDialog = await screen.findByRole("dialog", {
      name: "clean-deploy",
    });
    await chooseMode(user, cleanDialog, "Skill setting", "Follows acme/skills");

    expect(
      screen.queryByRole("dialog", { name: "Follow acme/skills again?" }),
    ).toBeNull();
    await waitFor(() => {
      expect(shell.writes()).toHaveLength(2);
    });
    expect(shell.writes()[1]).toEqual({
      kind: "set_mode",
      skillId: "imp-clean",
      mode: "follows",
      reason: "Switched to Follows acme/skills",
    });
  });

  it("asks Restore this version? before restoring a customized history version onto a Follows skill", async () => {
    const skill = importedSkill({
      skillId: "imp-history",
      name: "deploy-flow",
      version: "src-v2",
      mode: "follows",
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
        reason: "Set to Follows acme/skills",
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
        "Agents will use these edits again, and this skill will move to Frozen so future changes wait for approval.",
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

  it("restores a reach-only (customized: false) History version onto a Follows skill without moves-to-Frozen confirmation", async () => {
    reachPersonalComputer();
    const skill = importedSkill({
      skillId: "imp-reach-history",
      name: "deploy-flow",
      version: "src-v2",
      mode: "follows",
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
        reason: "Changed Applies to",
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
        name: /Changed Applies to/,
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
  it("shows 2 choices (Decline, Accept) and no compare toggle for an uncustomized source update", async () => {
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
        mode: "frozen",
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

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    await user.click(needsApprovalRowButton(strip, "deploy-checks", false));
    const review = await screen.findByRole("dialog", { name: "deploy-checks" });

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
    expect(within(review).getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(within(review).queryByRole("group", { name: "Compare" })).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Merge with an agent" }),
    ).toBeNull();
    expect(
      within(review).queryByRole("button", { name: "Take theirs" }),
    ).toBeNull();
  });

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
        mode: "frozen",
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

    const strip = await screen.findByRole("region", { name: "Needs approval" });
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
        mode: "frozen",
        customized: true,
        source: branchSkillSource("settled-v0"),
        waiting: [update],
      }),
    ];
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const updateRow = needsApprovalRowButton(strip, "deploy-checks", false);
    expect(within(updateRow).getByText("Update · acme/skills")).toBeTruthy();
    await user.click(
      within(strip).getByRole("checkbox", { name: "Select deploy-checks" }),
    );
    await user.click(within(strip).getByRole("button", { name: "Accept" }));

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
        mode: "frozen",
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

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    expect(
      within(strip).getByTestId("skills-needs-approval-count").textContent,
    ).toBe("1 waiting");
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
        mode: "frozen",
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

    const strip = await screen.findByRole("region", { name: "Needs approval" });
    const row = needsApprovalRowButton(strip, "deploy-checks", false);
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

describe("Connect GitHub from an unreadable private repository", () => {
  const PRIVATE = "acme/private-skills";
  const PRIVATE_SCAN = {
    outcome: "unreadable",
    owner: "acme",
    repo: "private-skills",
    canConnect: true,
  } as const;
  const FOUND_SCAN = {
    outcome: "ok",
    source: BRANCH_SCAN_SOURCE,
    truncated: false,
    skills: [
      {
        name: "private-skill",
        description: "A skill from the private repository.",
        path: "skills/private-skill",
        alreadyHere: false,
        reserved: false,
      },
    ],
  } as const;

  interface PrivateImport {
    readonly user: UserEvent;
    readonly dialog: HTMLElement;
    readonly mutating: () => number;
    readonly scans: () => number;
    readonly starts: () => number;
    readonly requests: (suffix: string) => number;
    readonly focus: () => void;
    readonly setAccounts: (accounts: GithubConnectorAccount[]) => void;
    readonly settle: (result: "pending" | "committed") => void;
  }

  /**
   * The Add skill dialog on a private repository: the first scan cannot read
   * it, the next one can. The cloud is the harness's fake of the connector
   * routes, for the environment the page is on.
   */
  async function openPrivateImport(
    environment: "team" | "personal",
    role: "owner" | "admin",
  ): Promise<PrivateImport> {
    const shell = new SkillStoreShell();
    let scans = 0;
    shell.onRepositoryScan = () => {
      scans += 1;
      return answered(scans === 1 ? PRIVATE_SCAN : FOUND_SCAN);
    };
    const { harness } = mountSkillsPage(shell, environment, role);
    bindSkillViewer(harness);
    const base = `/api/v3/environments/${String(shell.environmentId)}`;
    const github = `${base}/connector-installs/github`;
    const committedAccount = githubAccount(1, {
      status: "connected",
      revision: 3,
    });
    let accounts = [githubAccount(1, { status: "disconnected" })];
    let result: "pending" | "committed" = "pending";
    let pressId = "";
    let startCount = 0;
    harness.cloudResponses.set(`GET ${base}/connector-services`, () => ({
      status: 200,
      text: JSON.stringify({ connectors: [githubRow(accounts, false)] }),
    }));
    harness.cloudResponses.set(`POST ${github}/start`, (request) => {
      startCount += 1;
      const body: unknown = request.body;
      if (typeof body !== "object" || body === null || !("pressId" in body)) {
        throw new Error("The start carried no press.");
      }
      pressId = String(body.pressId);
      harness.cloudResponses.set(
        `POST ${github}/presses/${pressId}/status`,
        () => ({
          status: 200,
          text: JSON.stringify(
            result === "pending"
              ? { pressId, purpose: "install", result: { kind: "pending" } }
              : committedInstall(pressId, committedAccount),
          ),
        }),
      );
      return { status: 200, text: JSON.stringify(githubStartAnswer(pressId)) };
    });
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, PRIVATE);
    return {
      user,
      dialog,
      mutating: () => harness.queryClient.isMutating(),
      scans: () => scans,
      starts: () => startCount,
      requests: (suffix) =>
        harness.cloudRequests.filter(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname.endsWith(suffix),
        ).length,
      focus: () => {
        act(() => {
          window.dispatchEvent(new Event("focus"));
        });
      },
      setAccounts: (next) => {
        accounts = next;
      },
      settle: (next) => {
        result = next;
        if (next === "committed") accounts = [committedAccount];
      },
    };
  }

  it.each([
    { environment: "team", role: "admin" },
    { environment: "personal", role: "owner" },
  ] as const)(
    "keeps the dialog and the input, and searches again once for the committed account ($environment)",
    async ({ environment, role }) => {
      const page = await openPrivateImport(environment, role);
      const connect = await within(page.dialog).findByRole("button", {
        name: "Connect GitHub",
      });

      await page.user.click(connect);

      await waitFor(() =>
        expect(linkOpen.openLink).toHaveBeenCalledWith(
          GITHUB_AUTHORIZE_URL,
          "github-connect",
          null,
        ),
      );
      expect(page.starts()).toBe(1);
      // Connect stays on the dialog while the wait lasts, held by native `disabled`.
      expect(
        within(page.dialog).getByRole("button", { name: "Connect GitHub" }),
      ).toHaveProperty("disabled", true);
      // Only the pressed Connect GitHub shows the spinner.
      expect(
        within(page.dialog)
          .getAllByRole("button")
          .filter(
            (button) =>
              button.querySelector('[data-testid="pending-spinner"]') !== null,
          ),
      ).toEqual([
        within(page.dialog).getByRole("button", { name: "Connect GitHub" }),
      ]);
      // The wait's own Refresh and Cancel stay usable.
      const wait = within(page.dialog).getByText(
        "Waiting for GitHub",
      ).parentElement;
      if (wait === null) throw new Error("The wait has no controls.");
      expect(
        within(wait).getByRole("button", { name: "Refresh" }),
      ).toHaveProperty("disabled", false);
      expect(
        within(wait).getByRole("button", { name: "Cancel" }),
      ).toHaveProperty("disabled", false);
      expect(screen.getByLabelText("From a repository")).toHaveProperty(
        "value",
        PRIVATE,
      );
      expect(page.scans()).toBe(1);

      // Another editor's account moves the aggregate; this press has no result.
      page.setAccounts([githubAccount(2, { status: "connected" })]);
      page.focus();
      await waitFor(() => expect(page.requests("/status")).toBe(1));
      await waitFor(() => expect(page.mutating()).toBe(0));
      expect(page.scans()).toBe(1);

      page.settle("committed");
      page.focus();

      expect(
        await within(page.dialog).findByText("private-skill"),
      ).toBeTruthy();
      expect(page.scans()).toBe(2);
      expect(page.starts()).toBe(1);
    },
  );

  it("does not search again when the input changed while GitHub was open", async () => {
    const page = await openPrivateImport("team", "admin");
    const connect = await within(page.dialog).findByRole("button", {
      name: "Connect GitHub",
    });

    // Only intervals are fake, so waitFor, user-event and the query cache keep real timers.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const baseline = vi.getTimerCount();
      const user = userEvent.setup({
        advanceTimers: async (ms) => {
          await vi.advanceTimersByTimeAsync(ms);
        },
      });
      await user.click(connect);
      await within(page.dialog).findByText("Waiting for GitHub");
      expect(page.starts()).toBe(1);
      // The wait's 5s poll is running.
      expect(vi.getTimerCount()).toBeGreaterThan(baseline);

      await user.type(screen.getByLabelText("From a repository"), "x");

      // Editing the input ends the wait, and its poll with it.
      expect(vi.getTimerCount()).toBe(baseline);
      page.settle("committed");
      page.focus();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5001);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(page.scans()).toBe(1);
    expect(page.requests("/status")).toBe(0);
  });
});

// The skill harness signs the viewer into the store, while connector reads
// also check the identity on the fake host's current sign-in.
function bindSkillViewer(harness: TeamPageHarness) {
  const era = harness.auth.currentAuthEra();
  vi.spyOn(harness.auth, "currentAuthEra").mockReturnValue({
    ...era,
    identity: SIGNED_IN_USER,
  });
}
