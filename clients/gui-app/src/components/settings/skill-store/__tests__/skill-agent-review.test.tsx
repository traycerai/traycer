import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { requireViewingHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  hostScopeOptionFixture,
  teamComputerOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { SkillReview } from "@/lib/composer/skill-review";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { setMobileApp } from "@/lib/mobile-app";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  ENVIRONMENT_ID,
  bySource,
  SkillStoreShell,
  WHOLE_ENVIRONMENT,
  byBot,
  byPerson,
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  needsApprovalRowButtons,
  said,
  tooltipOf,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  type SkillSource,
  openNeedsApproval,
  REVIEW_ALL_NAME,
  selectionBar,
} from "./skill-store-test-support";
import { holdDrawing } from "./diff-drawing-gate";

const personalHost = vi.hoisted(() => ({ hosts: [] as HostScopeOption[] }));
const routerNavigation = vi.hoisted(() => ({
  navigate: vi.fn(() => Promise.resolve()),
}));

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

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

const NO_PERSONAL_TOOLTIP =
  "Connect one of your own hosts to review with an agent.";

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  routerNavigation.navigate.mockClear();
  window.localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useWorkspaceFoldersStore.setState({ byHost: {} });
  personalHost.hosts = [];
  setMobileApp(false);
});

afterEach(() => {
  unmountSkillsPage();
  __resetTabNavigationControllerForTesting();
  window.localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useWorkspaceFoldersStore.setState({ byHost: {} });
  personalHost.hosts = [];
  setMobileApp(false);
});

function rememberFolderOn(hostId: string): void {
  useWorkspaceFoldersStore.getState().addResolvedFolders(hostId, [
    {
      path: `/work/${hostId}`,
      name: hostId,
      repoIdentifier: null,
      hostId,
    },
  ]);
}

/**
 * The person's own awake sandbox, as the host list builds it. `burst` marks
 * one an agent created.
 */
function ownSandboxOption(options: {
  readonly hostId: string;
  readonly burst: boolean;
  readonly isActive: boolean;
}): HostScopeOption {
  const { hostId, burst, isActive } = options;
  return hostScopeOptionFixture({
    hostId,
    name: hostId,
    kind: "sandbox",
    isActive,
    connectable: true,
    sandbox: {
      state: "awake",
      registryState: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId, burst }),
      ownerKind: "user",
      teamOwned: false,
    },
  });
}

/** Which of the person's own sandboxes a fleet lists, in list order. */
type OwnSandboxes = "none" | "idle" | "active" | "agent" | "agent-then-idle";

function ownSandboxOptions(ownSandbox: OwnSandboxes): HostScopeOption[] {
  const created = { hostId: "own-sandbox", burst: false };
  const agentCreated = ownSandboxOption({
    hostId: "agent-sandbox",
    burst: true,
    isActive: false,
  });
  switch (ownSandbox) {
    case "none":
      return [];
    case "idle":
      return [ownSandboxOption({ ...created, isActive: false })];
    case "active":
      return [ownSandboxOption({ ...created, isActive: true })];
    case "agent":
      return [agentCreated];
    case "agent-then-idle":
      return [agentCreated, ownSandboxOption({ ...created, isActive: false })];
  }
}

/** A team's awake sandbox, its registry row naming the team, and active. */
function teamSandboxOption(): HostScopeOption {
  return hostScopeOptionFixture({
    hostId: "team-sandbox",
    name: "Team sandbox",
    kind: "sandbox",
    isActive: true,
    connectable: true,
    item: {
      ...sandboxHostListItemFixture("team-sandbox", "awake", false),
      owner: { kind: "team", id: "team-a", name: "Alpha" },
    },
    sandbox: {
      state: "awake",
      registryState: "awake",
      frozen: false,
      summary: sandboxSummaryFixture({ hostId: "team-sandbox", burst: false }),
      ownerKind: "team",
      teamOwned: true,
    },
  });
}

function seedMixedFleet(options: {
  readonly activePersonalOnline: boolean;
  readonly backupPersonalOnline: boolean;
  readonly ownSandbox: OwnSandboxes;
}): void {
  const sandboxes = ownSandboxOptions(options.ownSandbox);
  const hosts: HostScopeOption[] = [
    ...sandboxes,
    teamSandboxOption(),
    {
      ...teamComputerOptionFixture("team-machine", false),
      name: "Team runner",
    },
    hostScopeOptionFixture({
      hostId: "personal-backup",
      name: "Backup Mac",
      kind: "personal",
      isActive: false,
      connectable: options.backupPersonalOnline,
    }),
    hostScopeOptionFixture({
      hostId: "personal-active",
      name: "Active Mac",
      kind: "personal",
      isActive: true,
      connectable: options.activePersonalOnline,
    }),
  ];
  personalHost.hosts = hosts;
  const readyComputers = [
    "team-sandbox",
    "team-machine",
    ...(options.backupPersonalOnline ? ["personal-backup"] : []),
    ...(options.activePersonalOnline ? ["personal-active"] : []),
    ...sandboxes.map((sandbox) => sandbox.hostId),
  ];
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: "team-sandbox",
        kind: "remote",
        teamOwned: true,
        route: "relay",
      },
      {
        hostId: "team-machine",
        kind: "remote",
        teamOwned: true,
        route: "relay",
      },
      {
        hostId: "personal-backup",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
      {
        hostId: "personal-active",
        kind: "local",
        teamOwned: false,
        route: "direct",
      },
      ...sandboxes.map((sandbox) => ({
        hostId: sandbox.hostId,
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      })),
    ],
    localHostId: options.activePersonalOnline ? "personal-active" : null,
    readyComputers,
    pool: "disabled",
  });
  rememberFolderOn("personal-active");
  rememberFolderOn("personal-backup");
}

/** A skill imported from acme/skills and edited here since `settled`, the repository's own text. */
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

function waitingSkillsSet(): ListedSkill[] {
  return [
    listedSkill({
      skillId: "deploy",
      shared: null,
      mode: "supervised",
      inUse: null,
      waiting: [
        waitingChange({
          version: "deploy-w1",
          name: "deploy",
          description: "Deploy safely.",
          places: [WHOLE_ENVIRONMENT],
          by: byBot("Scribe"),
          at: minutesAgo(15),
        }),
      ],
    }),
    listedSkill({
      skillId: "triage",
      shared: "triage-v1",
      mode: "supervised",
      inUse: {
        version: "triage-v1",
        name: "triage",
        description: "Sort incoming reports.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(180),
      },
      waiting: [
        waitingChange({
          version: "triage-w1",
          name: "triage",
          by: byPerson("Dana"),
          at: minutesAgo(25),
          changes: { text: true, places: false },
        }),
      ],
    }),
    listedSkill({
      skillId: "copy-review",
      customized: true,
      source: importedFrom("review-settled"),
      shared: "review-ours",
      mode: "supervised",
      inUse: {
        version: "review-ours",
        name: "review-rules",
        description: "Team review rules.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(180),
      },
      waiting: [
        waitingChange({
          version: "review-agent-w1",
          name: "review-rules",
          by: byBot("Release bot"),
          at: minutesAgo(40),
        }),
        waitingChange({
          version: "review-source-w2",
          name: "review-rules",
          by: bySource("acme/skills"),
          reason: "",
          at: minutesAgo(55),
        }),
      ],
    }),
    listedSkill({
      skillId: "copy-changed",
      customized: true,
      source: importedFrom("changed-settled"),
      shared: "changed-ours",
      mode: "supervised",
      inUse: {
        version: "changed-ours",
        name: "imported-notes",
        description: "Edited imported copy.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(180),
      },
      waiting: [
        waitingChange({
          version: "changed-source-v2",
          name: "imported-notes",
          by: bySource("acme/skills"),
          reason: "",
          at: minutesAgo(90),
        }),
      ],
    }),
  ];
}

function buildShell(skills: readonly ListedSkill[]): SkillStoreShell {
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
        { "SKILL.md": `Proposed ${change.version}.\n` },
        { name: change.name },
      );
    }
  }
  return shell;
}

const ATTACHED_PROMPT =
  "Go through these skill changes with me. Tell me what each one would change and what you would do with it. Wait for my go-ahead before you approve or decline any of them.";

function toReview(
  skill: Pick<Attached, "skillId" | "name" | "what" | "kind">,
  changes: number,
): Attached {
  return { ...skill, changes, included: true };
}

type Attached = SkillReview["skills"][number];

const DEPLOY = toReview(
  { skillId: "deploy", name: "deploy", what: "new skill", kind: "New skill" },
  1,
);
const TRIAGE = toReview(
  { skillId: "triage", name: "triage", what: "change", kind: "Change" },
  1,
);
const REVIEW_RULES = toReview(
  {
    skillId: "copy-review",
    name: "review-rules",
    what: "2 changes",
    kind: "2 changes",
  },
  2,
);
const IMPORTED_NOTES = toReview(
  {
    skillId: "copy-changed",
    name: "imported-notes",
    what: "update from acme/skills",
    kind: "Update",
  },
  1,
);

/** Skills attached to the message: what its card shows, and in `text` what the agent reads. */
function attachment(text: string, skills: SkillReview["skills"]): JsonContent {
  return {
    type: "skillReview",
    attrs: {
      environmentId: ENVIRONMENT_ID,
      environmentName: "Acme",
      skills,
    },
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** Everything `waitingSkillsSet` holds, attached when none is ticked. */
const ALL_WAITING = attachment(
  "Skills to review in Acme: deploy (new skill), triage (change), review-rules (2 changes), imported-notes (update from acme/skills).",
  [DEPLOY, TRIAGE, REVIEW_RULES, IMPORTED_NOTES],
);

const THREE_TICKED = attachment(
  "Skills to review in Acme: deploy (new skill), triage (change), review-rules (2 changes).",
  [DEPLOY, TRIAGE, REVIEW_RULES],
);

function expectFolderlessDraft(
  hostId: string,
  prompt: string,
  attached: JsonContent | null,
): void {
  const drafts = useLandingDraftStore.getState().drafts;
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatchObject({
    namedHostId: hostId,
    closed: false,
    workspace: {
      folders: [],
      folderInfoByPath: {},
      primaryPath: null,
    },
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: prompt }],
        },
        ...(attached === null ? [] : [attached]),
      ],
    },
  });
  expect(useLandingDraftStore.getState().activeDraftId).toBe(drafts[0].id);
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

describe("Review with an agent and Merge with an agent", () => {
  it("picks the active online personal computer, never a team sandbox or team machine, and opens a folderless chat with every waiting skill attached", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: true,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();

    await user.click(screen.getByRole("button", { name: REVIEW_ALL_NAME }));

    await waitFor(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
    );
    expectFolderlessDraft("personal-active", ATTACHED_PROMPT, ALL_WAITING);
  });

  it("falls back to the first online personal computer when the active personal computer is offline, never a team sandbox or team machine", async () => {
    seedMixedFleet({
      activePersonalOnline: false,
      backupPersonalOnline: true,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "deploy");
    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    await user.click(
      screen.getByRole("button", { name: "Review with an agent" }),
    );

    await waitFor(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
    );
    expectFolderlessDraft("personal-backup", ATTACHED_PROMPT, THREE_TICKED);
  });

  it.each([
    {
      preferred: "the active own sandbox over a computer",
      ownSandbox: "active" as const,
      backupPersonalOnline: true,
      hostId: "own-sandbox",
    },
    {
      preferred: "a computer over an idle own sandbox",
      ownSandbox: "idle" as const,
      backupPersonalOnline: true,
      hostId: "personal-backup",
    },
    {
      preferred: "the own sandbox when no computer is online",
      ownSandbox: "idle" as const,
      backupPersonalOnline: false,
      hostId: "own-sandbox",
    },
    {
      preferred: "an agent-created own sandbox when it is all that is online",
      ownSandbox: "agent" as const,
      backupPersonalOnline: false,
      hostId: "agent-sandbox",
    },
    {
      preferred: "a sandbox the person created over an agent-created one",
      ownSandbox: "agent-then-idle" as const,
      backupPersonalOnline: false,
      hostId: "own-sandbox",
    },
    {
      preferred: "a computer over an agent-created own sandbox",
      ownSandbox: "agent" as const,
      backupPersonalOnline: true,
      hostId: "personal-backup",
    },
  ])(
    "picks $preferred",
    async ({ ownSandbox, backupPersonalOnline, hostId }) => {
      seedMixedFleet({
        activePersonalOnline: false,
        backupPersonalOnline,
        ownSandbox,
      });
      rememberFolderOn(hostId);
      mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
      const user = userEvent.setup();
      await openNeedsApproval();

      await user.click(screen.getByRole("button", { name: REVIEW_ALL_NAME }));

      await waitFor(() =>
        expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
      );
      expectFolderlessDraft(hostId, ATTACHED_PROMPT, ALL_WAITING);
    },
  );

  it("attaches only the skills a search leaves shown, when none is ticked", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.type(
      screen.getByRole("searchbox", { name: "Search changes" }),
      "triage",
    );
    await waitFor(() =>
      expect(needsApprovalRowButtons(strip, false).map(said)).toEqual([
        "triage",
      ]),
    );
    await user.click(screen.getByRole("button", { name: REVIEW_ALL_NAME }));

    await waitFor(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
    );
    expectFolderlessDraft(
      "personal-active",
      ATTACHED_PROMPT,
      attachment("Skills to review in Acme: triage (change).", [TRIAGE]),
    );
  });

  it.each([
    {
      pressed: "the button over the table",
      found: () => screen.getByRole("button", { name: REVIEW_ALL_NAME }),
      attached: ALL_WAITING,
    },
    {
      pressed: "the bar's button",
      found: () =>
        within(selectionBar()).getByRole("button", {
          name: "Review with an agent",
        }),
      attached: attachment("Skills to review in Acme: triage (change).", [
        TRIAGE,
      ]),
    },
  ])(
    "attaches to $pressed, with a skill ticked, what that one means",
    async ({ found, attached }) => {
      seedMixedFleet({
        activePersonalOnline: true,
        backupPersonalOnline: false,
        ownSandbox: "none",
      });
      mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
      const user = userEvent.setup();
      const strip = await openNeedsApproval();

      await tickSkill(user, strip, "triage");
      await user.click(found());

      await waitFor(() =>
        expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
      );
      expectFolderlessDraft("personal-active", ATTACHED_PROMPT, attached);
    },
  );

  it("starts no chat from a review's agent button while the next change is on its way", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();
    await user.click(needsApprovalRowButtons(strip, false)[0]);
    const review = await screen.findByRole("dialog", { name: "deploy" });
    const agent = () =>
      within(review).getByRole("button", { name: "Review with an agent" });
    await waitFor(() =>
      expect(agent().getAttribute("aria-disabled")).toBeNull(),
    );
    // The next is compared and not yet drawn, so this one stays.
    const draw = holdDrawing();

    await user.click(
      within(review).getByRole("button", { name: "Next change" }),
    );

    expect(screen.getByRole("dialog", { name: "deploy" })).toBe(review);
    expect(agent().getAttribute("aria-disabled")).toBe("true");
    await user.click(agent());
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    draw();
  });

  it("launches the same folderless selected-skills prompt from the bulk confirmation dialog", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "deploy");
    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );

    const confirm = await screen.findByRole("dialog", {
      name: "Approve selected changes?",
    });
    await user.click(
      within(confirm).getByRole("button", { name: "Review with an agent" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectFolderlessDraft("personal-active", ATTACHED_PROMPT, THREE_TICKED);
  });

  it("calls a waiting restore a restore and a move who gets it, in the bulk confirmation and in the prompt it launches", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    const restoring = listedSkill({
      skillId: "old-notes",
      shared: "old-notes-gone",
      mode: "supervised",
      inUse: null,
      waiting: [
        waitingChange({
          version: "old-notes-w1",
          name: "old-notes",
          at: minutesAgo(100),
          changes: { text: true, places: true },
        }),
      ],
    });
    const moving = listedSkill({
      skillId: "house-style",
      shared: "house-style-v1",
      mode: "supervised",
      inUse: {
        version: "house-style-v1",
        name: "house-style",
        description: "How we write.",
        places: [WHOLE_ENVIRONMENT],
        changedAt: minutesAgo(180),
      },
      waiting: [
        waitingChange({
          version: "house-style-w1",
          name: "house-style",
          at: minutesAgo(110),
          changes: { text: false, places: true },
        }),
      ],
    });
    mountSkillsPage(
      buildShell([...waitingSkillsSet(), restoring, moving]),
      "team",
      "admin",
    );
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await tickSkill(user, strip, "review-rules");
    await tickSkill(user, strip, "old-notes");
    await tickSkill(user, strip, "house-style");
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );

    const confirm = await screen.findByRole("dialog", {
      name: "Approve selected changes?",
    });
    expect(
      within(confirm).getByText(
        "Ready to approve now: old-notes (restore) and house-style (who gets it).",
      ),
    ).toBeTruthy();
    await user.click(
      within(confirm).getByRole("button", { name: "Review with an agent" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectFolderlessDraft(
      "personal-active",
      ATTACHED_PROMPT,
      attachment(
        "Skills to review in Acme: review-rules (2 changes), old-notes (restore), house-style (who gets it).",
        [
          REVIEW_RULES,
          toReview(
            {
              skillId: "old-notes",
              name: "old-notes",
              what: "restore",
              kind: "Restore",
            },
            1,
          ),
          toReview(
            {
              skillId: "house-style",
              name: "house-style",
              what: "who gets it",
              kind: "Who gets it",
            },
            1,
          ),
        ],
      ),
    );
  });

  it("opens a folderless chat with the single-skill prompt from an ordinary review footer", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(needsApprovalRowButton(strip, "triage", false));
    const dialog = await screen.findByRole("dialog", { name: "triage" });
    await within(dialog).findByTestId("diff-patch");
    await user.click(
      within(dialog).getByRole("button", { name: "Review with an agent" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectFolderlessDraft(
      "personal-active",
      "Go through these skill changes in Acme with me: triage (change). Tell me what each one would change and what you would do with it. Wait for my go-ahead before you approve or decline any of them.",
      attachment("Skills to review in Acme: triage (change).", [TRIAGE]),
    );
  });

  it("opens a folderless chat with the (2 changes) prompt and the skill's card from a competing dialog's Merge with an agent", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const dialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    await within(dialog).findByTestId("diff-patch");
    await user.click(
      within(dialog).getByRole("button", { name: "Merge with an agent" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectFolderlessDraft(
      "personal-active",
      "Merge these 2 changes to review-rules into one and show me the result before you save it.",
      attachment("Skills to review in Acme: review-rules (2 changes).", [
        REVIEW_RULES,
      ]),
    );
  });

  it("opens a folderless chat with the merge prompt and the skill's card for a repository's update from Merge with an agent", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    await user.click(needsApprovalRowButton(strip, "imported-notes", false));
    const dialog = await screen.findByRole("dialog", {
      name: "imported-notes",
    });
    await within(dialog).findByTestId("diff-patch");
    const merge = within(dialog).getByRole("button", {
      name: "Merge with an agent",
    });
    await waitFor(() => expect(merge.hasAttribute("disabled")).toBe(false));
    await user.click(merge);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expectFolderlessDraft(
      "personal-active",
      "acme/skills updated imported-notes, which we edited. Merge its update into ours and show me the result before you save it.",
      attachment(
        "Skills to review in Acme: imported-notes (update from acme/skills).",
        [IMPORTED_NOTES],
      ),
    );
  });

  it("disables Review with an agent and Merge with an agent with a tooltip when only a team sandbox and team machine are online", async () => {
    seedMixedFleet({
      activePersonalOnline: false,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    // Header button: aria-disabled="true", tooltip shown, clicking starts no draft.
    const headerReview = screen.getByRole("button", {
      name: REVIEW_ALL_NAME,
    });
    expect(headerReview.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(headerReview)).toBe(NO_PERSONAL_TOOLTIP);
    await user.click(headerReview);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(routerNavigation.navigate).not.toHaveBeenCalled();

    // Single-change ordinary review footer button.
    await user.click(needsApprovalRowButton(strip, "triage", false));
    const singleDialog = await screen.findByRole("dialog", { name: "triage" });
    await within(singleDialog).findByTestId("diff-patch");
    const singleReview = within(singleDialog).getByRole("button", {
      name: "Review with an agent",
    });
    expect(singleReview.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(singleReview)).toBe(NO_PERSONAL_TOOLTIP);
    await user.click(singleReview);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    await user.click(
      within(singleDialog).getByRole("button", { name: "Close" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // 2 changes dialog Merge with an agent button.
    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const competingDialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    await within(competingDialog).findByTestId("diff-patch");
    const competingMerge = within(competingDialog).getByRole("button", {
      name: "Merge with an agent",
    });
    expect(competingMerge.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(competingMerge)).toBe(NO_PERSONAL_TOOLTIP);
    await user.click(competingMerge);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(routerNavigation.navigate).not.toHaveBeenCalled();
  });

  it("keeps Review all with an agent in its place where nothing matches, off and without a press", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: true,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();

    await user.type(
      screen.getByRole("searchbox", { name: "Search changes" }),
      "nothing of the kind",
    );
    await screen.findByText("Nothing matches.");
    const review = screen.getByRole("button", { name: REVIEW_ALL_NAME });
    expect(review.getAttribute("aria-disabled")).toBe("true");
    await user.click(review);

    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(routerNavigation.navigate).not.toHaveBeenCalled();
  });

  it("hides Review with an agent and Merge with an agent on phone even when a personal computer is online", async () => {
    setMobileApp(true);
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    const strip = await openNeedsApproval();

    expect(screen.queryByRole("button", { name: REVIEW_ALL_NAME })).toBeNull();

    // The bar of the ticked rows and the bulk confirmation hide it too.
    await tickSkill(user, strip, "triage");
    await tickSkill(user, strip, "review-rules");
    expect(
      within(selectionBar()).queryByRole("button", {
        name: "Review with an agent",
      }),
    ).toBeNull();
    await user.click(
      within(selectionBar()).getByRole("button", { name: "Approve" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Approve selected changes?",
    });
    expect(
      within(confirm).queryByRole("button", { name: "Review with an agent" }),
    ).toBeNull();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Single-change ordinary review footer hides it.
    await user.click(needsApprovalRowButton(strip, "triage", false));
    const singleDialog = await screen.findByRole("dialog", { name: "triage" });
    await within(singleDialog).findByTestId("diff-patch");
    expect(
      within(singleDialog).queryByRole("button", {
        name: "Review with an agent",
      }),
    ).toBeNull();
    await user.click(
      within(singleDialog).getByRole("button", { name: "Close" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // 2 changes dialog footer hides Merge with an agent.
    await user.click(needsApprovalRowButton(strip, "review-rules", false));
    const competingDialog = await screen.findByRole("dialog", {
      name: "review-rules",
    });
    await within(competingDialog).findByTestId("diff-patch");
    expect(
      within(competingDialog).queryByRole("button", {
        name: "Merge with an agent",
      }),
    ).toBeNull();
  });

  it("never picks a physical computer moved into a team even when it has kind personal and is online", async () => {
    const teamMovedItem: HostListItem = {
      hostId: "team-moved-mac",
      displayName: "Team moved Mac",
      platform: "darwin-arm64",
      kind: "personal",
      publicKey: "pk",
      createdAt: new Date(0).toISOString(),
      updatePolicy: "manual",
      owner: { kind: "team", id: "team-acme", name: "Acme" },
      status: {
        connectivity: "connectable",
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.4.2",
        lastSeenAt: new Date(0).toISOString(),
      },
    };
    personalHost.hosts = [
      hostScopeOptionFixture({
        hostId: "team-moved-mac",
        name: "Team moved Mac",
        kind: "personal",
        isActive: true,
        connectable: true,
        item: teamMovedItem,
      }),
      hostScopeOptionFixture({
        hostId: "personal-offline",
        name: "Personal Mac",
        kind: "personal",
        isActive: false,
        connectable: false,
        health: {
          state: "offline",
          label: "Offline",
          detail: null,
          tone: "idle",
        },
      }),
    ];
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "team-moved-mac",
          kind: "local",
          teamOwned: true,
          route: "direct",
        },
        {
          hostId: "personal-offline",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      localHostId: "team-moved-mac",
      readyComputers: ["team-moved-mac"],
      pool: "disabled",
    });

    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();

    const reviewButton = screen.getByRole("button", {
      name: REVIEW_ALL_NAME,
    });
    expect(reviewButton.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(reviewButton)).toBe(NO_PERSONAL_TOOLTIP);
    await user.click(reviewButton);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(routerNavigation.navigate).not.toHaveBeenCalled();
  });

  it("never picks a sandbox known as a team's only through its sandbox row", async () => {
    seedMixedFleet({
      activePersonalOnline: false,
      backupPersonalOnline: false,
      ownSandbox: "active",
    });
    // Neither the registry row nor a directory entry names the owner yet.
    personalHost.hosts = personalHost.hosts.map((host) =>
      host.hostId === "own-sandbox" && host.sandbox !== null
        ? {
            ...host,
            item: sandboxHostListItemFixture("own-sandbox", "awake", false),
            sandbox: { ...host.sandbox, ownerKind: "team", teamOwned: true },
          }
        : host,
    );
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();

    const reviewButton = screen.getByRole("button", {
      name: REVIEW_ALL_NAME,
    });
    expect(reviewButton.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(reviewButton)).toBe(NO_PERSONAL_TOOLTIP);
    await user.click(reviewButton);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(routerNavigation.navigate).not.toHaveBeenCalled();
  });

  function seedUnknownOwnerSandbox(): void {
    seedMixedFleet({
      activePersonalOnline: false,
      backupPersonalOnline: false,
      ownSandbox: "active",
    });
    // It is the only host listed, and nothing says it is a team's.
    personalHost.hosts = personalHost.hosts.flatMap((host) =>
      host.hostId === "own-sandbox" && host.sandbox !== null
        ? [{ ...host, sandbox: { ...host.sandbox, ownerKind: "unknown" } }]
        : [],
    );
  }

  /** Listed alone and ready, with no row or directory entry naming an owner. */
  function seedUnownedTeamComputer(): void {
    const computer = teamComputerOptionFixture("unowned-computer", false);
    if (computer.item === null) throw new Error("expected a registry row");
    personalHost.hosts = [
      {
        ...computer,
        isActive: true,
        item: { ...computer.item, owner: undefined },
      },
    ];
    mountLoneHost("unowned-computer");
  }

  /** Active, connectable and ready, so only its owner can rule it out. */
  function seedAgentSandbox(ownerKind: "team" | "unknown"): void {
    const option = ownSandboxOption({
      hostId: "agent-sandbox",
      burst: true,
      isActive: true,
    });
    if (option.sandbox === null) throw new Error("expected a sandbox row");
    personalHost.hosts = [
      { ...option, sandbox: { ...option.sandbox, ownerKind } },
    ];
    mountLoneHost("agent-sandbox");
  }

  function mountLoneHost(hostId: string): void {
    mountTestSelectionAuthority({
      hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
      localHostId: null,
      readyComputers: [hostId],
      pool: "disabled",
    });
  }

  it.each([
    {
      name: "a sandbox whose owner is not known",
      seed: seedUnknownOwnerSandbox,
    },
    {
      name: "a team's computer whose row has no owner",
      seed: seedUnownedTeamComputer,
    },
    {
      name: "a team's agent-created sandbox",
      seed: () => seedAgentSandbox("team"),
    },
    {
      name: "an agent-created sandbox whose owner is not known",
      seed: () => seedAgentSandbox("unknown"),
    },
  ])("never picks $name", async ({ seed }) => {
    seed();
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();

    const reviewButton = screen.getByRole("button", {
      name: REVIEW_ALL_NAME,
    });
    expect(reviewButton.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(reviewButton)).toBe(NO_PERSONAL_TOOLTIP);
    await user.click(reviewButton);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(routerNavigation.navigate).not.toHaveBeenCalled();
  });

  function seedUnavailablePersonalFleet(
    includeReportedReachable: boolean,
  ): void {
    const hosts: HostScopeOption[] = [
      hostScopeOptionFixture({
        hostId: "personal-stopped",
        name: "Stopped Mac",
        kind: "personal",
        isActive: true,
        connectable: true,
        health: {
          state: "stopped",
          label: "Stopped",
          detail: null,
          tone: "idle",
        },
      }),
      hostScopeOptionFixture({
        hostId: "personal-offline-grace",
        name: "Grace Mac",
        kind: "personal",
        isActive: false,
        connectable: true,
        health: {
          state: "offline",
          label: "Offline",
          detail: null,
          tone: "idle",
        },
      }),
      hostScopeOptionFixture({
        hostId: "personal-setting-up",
        name: "New Mac",
        kind: "personal",
        isActive: false,
        connectable: true,
        settingUp: true,
      }),
      ...(includeReportedReachable
        ? [
            hostScopeOptionFixture({
              hostId: "personal-reported",
              name: "Reported Mac",
              kind: "personal",
              isActive: false,
              connectable: true,
              health: {
                state: "reported-reachable",
                label: "Reachable",
                detail: null,
                tone: "live",
              },
            }),
          ]
        : []),
    ];
    personalHost.hosts = hosts;
    const fleet = [
      {
        hostId: "personal-stopped",
        kind: "local" as const,
        teamOwned: false,
        route: "direct" as const,
      },
      {
        hostId: "personal-offline-grace",
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      },
      {
        hostId: "personal-setting-up",
        kind: "remote" as const,
        teamOwned: false,
        route: "relay" as const,
      },
      ...(includeReportedReachable
        ? [
            {
              hostId: "personal-reported",
              kind: "remote" as const,
              teamOwned: false,
              route: "relay" as const,
            },
          ]
        : []),
    ];
    mountTestSelectionAuthority({
      hosts: fleet,
      localHostId: "personal-stopped",
      readyComputers: fleet.map((entry) => entry.hostId),
      pool: "disabled",
    });
    if (includeReportedReachable) {
      rememberFolderOn("personal-reported");
    }
  }

  it("disables Review with an agent when personal hosts are stopped, offline, or setting up even if connectable", async () => {
    seedUnavailablePersonalFleet(false);
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();

    const disabledButton = screen.getByRole("button", {
      name: REVIEW_ALL_NAME,
    });
    expect(disabledButton.getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(disabledButton)).toBe(NO_PERSONAL_TOOLTIP);
    await user.click(disabledButton);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(routerNavigation.navigate).not.toHaveBeenCalled();
  });

  it("falls back to a reported-reachable personal host when other personal hosts are stopped, offline, or setting up", async () => {
    seedUnavailablePersonalFleet(true);
    mountSkillsPage(buildShell(waitingSkillsSet()), "team", "admin");
    const user = userEvent.setup();
    await openNeedsApproval();

    const enabledButton = screen.getByRole("button", {
      name: REVIEW_ALL_NAME,
    });
    expect(enabledButton.getAttribute("aria-disabled")).toBeNull();
    await user.click(enabledButton);

    await waitFor(() =>
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1),
    );
    expectFolderlessDraft("personal-reported", ATTACHED_PROMPT, ALL_WAITING);
  });

  it("names and attaches the team's environment when reviewing a team's skill that everyone gets from Personal", async () => {
    seedMixedFleet({
      activePersonalOnline: true,
      backupPersonalOnline: false,
      ownSandbox: "none",
    });
    const teamEverywhere = listedSkill({
      skillId: "team-shared",
      owner: { kind: "team", name: "Acme", environmentId: "env-acme" },
      reviewer: true,
      mode: "supervised",
      shared: "team-shared-v1",
      inUse: {
        version: "team-shared-v1",
        name: "team-shared",
        description: "Team-wide style rules.",
        places: [{ kind: "all_users" }],
        changedAt: minutesAgo(180),
      },
      waiting: [
        waitingChange({
          version: "team-shared-w1",
          name: "team-shared",
          by: byPerson("Dana"),
          at: minutesAgo(20),
          places: [{ kind: "all_users" }],
          changes: { text: true, places: false },
        }),
      ],
    });
    mountSkillsPage(buildShell([teamEverywhere]), "personal", "owner");
    const user = userEvent.setup();

    await user.click(await findListRow("team-shared"));
    const detail = await screen.findByRole("dialog", { name: "team-shared" });
    await user.click(within(detail).getByRole("button", { name: "Review" }));

    const review = await screen.findByRole("dialog", { name: "team-shared" });
    await within(review).findByTestId("diff-patch");
    await user.click(
      within(review).getByRole("button", { name: "Review with an agent" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const attached = attachment(
      "Skills to review in Acme: team-shared (change).",
      [
        toReview(
          {
            skillId: "team-shared",
            name: "team-shared",
            what: "change",
            kind: "Change",
          },
          1,
        ),
      ],
    );
    expectFolderlessDraft(
      "personal-active",
      "Go through these skill changes in Acme with me: team-shared (change). Tell me what each one would change and what you would do with it. Wait for my go-ahead before you approve or decline any of them.",
      { ...attached, attrs: { ...attached.attrs, environmentId: "env-acme" } },
    );
  });
});
