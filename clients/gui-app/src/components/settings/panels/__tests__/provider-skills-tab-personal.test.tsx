import type {
  ProviderNativeScope,
  ProviderSkill,
} from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AntigravityAccountTabContext } from "@/components/settings/panels/antigravity-account-selection";
import { ProviderPluginsTab } from "@/components/settings/panels/provider-plugins-tab";
import { ProviderSkillsTab } from "@/components/settings/panels/provider-skills-tab";
import { pinProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

// A host from before environments unless a case says otherwise.
vi.mock("../use-skill-environment-route", () => ({
  useSkillEnvironmentRoute: () => ({
    hostRunsEnvironments: fixtures.hostRunsEnvironments,
    served: null,
    hostClient: null,
    writing: false,
    write: () => Promise.resolve(null),
  }),
}));

const fixtures = vi.hoisted(() => ({
  hostRunsEnvironments: false,
  skills: [] as ProviderSkill[],
  readOnly: false,
  projectWithNoFolder: false,
}));

vi.mock("@/components/settings/panels/use-provider-native-scope", async () => {
  const { GLOBAL_ONLY_NATIVE_SCOPE } =
    await import("@/components/settings/panels/__tests__/provider-native-scope-test-mocks");
  return {
    useProviderNativeScope: () =>
      fixtures.projectWithNoFolder
        ? {
            ...GLOBAL_ONLY_NATIVE_SCOPE,
            effectiveScope: "project" as const,
            projectNeedsWorkspace: true,
          }
        : GLOBAL_ONLY_NATIVE_SCOPE,
  };
});

vi.mock("@/hooks/providers/use-providers-skills-list-query", () => ({
  useProvidersSkillsList: () => ({
    data: { skills: fixtures.skills, readOnly: fixtures.readOnly },
    isLoading: false,
    isPending: false,
    isError: false,
    error: null,
  }),
}));

// The account bar reads the host's provider list only to word its sign-in offers.
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({ data: undefined }),
}));

vi.mock("@/hooks/providers/use-providers-plugins-list-query", () => ({
  useProvidersPluginsList: () => ({
    data: { plugins: [] },
    isLoading: false,
    isPending: false,
    isError: false,
    error: null,
  }),
}));

vi.mock("@/hooks/providers/use-providers-plugins-mutate-mutation", () => ({
  useProvidersPluginsMutate: () => ({
    mutate: vi.fn<() => void>(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/providers/use-providers-plugin-icon-query", () => ({
  useProvidersPluginIcon: () => ({ data: undefined }),
}));

vi.mock("@/hooks/providers/use-providers-skills-mutate-mutation", () => ({
  useProvidersSkillsMutate: () => ({
    mutate: vi.fn<() => void>(),
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => null };
});

vi.mock("@/hooks/workspace/use-read-file-query", () => ({
  useWorkspaceReadFile: () => ({
    data: {
      content: "---\nname: own-skill\ndescription: Mine\n---\n\n# Use\n",
      truncated: false,
      error: null,
    },
    isPending: false,
    isError: false,
    error: null,
  }),
}));

const ALL_WRITES: readonly ProviderNativeScope[] = ["global"];

function skillsState(): ProviderCliState {
  return {
    providerId: "codex",
    enabled: true,
    disabledBy: null,
    nativeCapabilities: {
      supportedTabs: ["skills"],
      mcp: null,
      plugins: null,
      skills: {
        actionScopes: {
          list: ["global"],
          add: [],
          create: [...ALL_WRITES],
          import: [...ALL_WRITES],
          remove: [...ALL_WRITES],
          inspect: [...ALL_WRITES],
          edit: [...ALL_WRITES],
          update: [...ALL_WRITES],
        },
      },
      modelProviders: null,
    },
    selected: { kind: "bundled" },
    candidates: [],
    auth: { status: "unknown", badgeText: null, label: null, detail: null },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [],
  };
}

const OWN_SKILL: ProviderSkill = {
  name: "own-skill",
  description: "A skill in the provider's own folder.",
  path: "/Users/dev/.codex/skills/own-skill",
  source: "provider",
  origin: "owner/repo",
};

const HAND_PLACED: ProviderSkill = {
  name: "hand-placed",
  description: "Put in the shared folder by hand.",
  path: "/Users/dev/.agents/skills/hand-placed",
  source: "shared",
};

const PERSONAL: EnvironmentPick = { kind: "personal" };
const THIS_COMPUTER: EnvironmentPick = {
  kind: "local",
  hostId: "host-1",
  hostName: "Mac",
};

const EMPTY_STATE_LINE = /can.t add them/;
const NO_FOLDER_LINE =
  "Choose a project folder above to manage project-scoped skills on this host.";

function showTabAs(pick: EnvironmentPick): void {
  useSettingsEnvironmentPickStore.setState({ pick });
  render(<ProviderSkillsTab state={skillsState()} />);
}

/** A provider that reads skills but offers no way to add one. */
function showReadOnlyProviderTabAs(pick: EnvironmentPick): void {
  const state = skillsState();
  if (state.nativeCapabilities.skills === null) throw new Error("no skills");
  state.nativeCapabilities.skills.actionScopes.create = [];
  state.nativeCapabilities.skills.actionScopes.import = [];
  useSettingsEnvironmentPickStore.setState({ pick });
  render(<ProviderSkillsTab state={state} />);
}

function openOwnSkill(): void {
  fireEvent.click(screen.getByRole("button", { name: /^Open own-skill/ }));
}

beforeEach(() => {
  fixtures.skills = [OWN_SKILL];
  fixtures.readOnly = false;
  fixtures.projectWithNoFolder = false;
  fixtures.hostRunsEnvironments = false;
});

afterEach(() => {
  cleanup();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

describe("the provider Skills tab under Personal", () => {
  it("lists the skills and opens one", () => {
    showTabAs(PERSONAL);

    openOwnSkill();

    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("offers no Add skill, though the provider can create and import", () => {
    showTabAs(PERSONAL);

    expect(screen.queryByRole("button", { name: /Add skill/ })).toBeNull();
  });

  it("offers no Edit, Update from source or Remove in a skill's dialog", () => {
    showTabAs(PERSONAL);

    openOwnSkill();

    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Update from source" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });

  it("says nothing about adding skills when the list is empty", () => {
    fixtures.skills = [];
    showReadOnlyProviderTabAs(PERSONAL);

    expect(
      screen.getByText("Skills give agents instructions for a kind of task."),
    ).toBeTruthy();
    expect(screen.queryByText(EMPTY_STATE_LINE)).toBeNull();
  });

  it("shows the list alone, with no read-only notice, for an Antigravity account whose skills are read-only", () => {
    fixtures.readOnly = true;
    showTabAs(PERSONAL);

    expect(
      screen.queryByTestId("antigravity-server-skills-read-only-notice"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /^Open own-skill/ }),
    ).toBeTruthy();
  });

  it("shows a shared-folder skill's path and no sentence about managing it elsewhere", () => {
    fixtures.hostRunsEnvironments = true;
    fixtures.skills = [HAND_PLACED];
    showTabAs(PERSONAL);

    fireEvent.click(screen.getByRole("button", { name: /^Open hand-placed/ }));

    expect(screen.getByText(HAND_PLACED.path)).toBeTruthy();
    expect(screen.queryByText(/Traycer reads this folder/)).toBeNull();
  });

  it("says nothing about managing project skills when the Project scope has no folder", () => {
    fixtures.projectWithNoFolder = true;
    showTabAs(PERSONAL);

    expect(screen.getByText("Select a folder")).toBeTruthy();
    expect(screen.queryByText(NO_FOLDER_LINE)).toBeNull();
  });
});

describe("the provider Skills tab on a computer's own row", () => {
  it("offers Add skill, and Edit, Update from source and Remove in a skill's dialog", () => {
    showTabAs(THIS_COMPUTER);

    expect(screen.getByRole("button", { name: /Add skill/ })).toBeTruthy();
    openOwnSkill();

    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Update from source" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("draws the line about adding skills when the list is empty and the provider cannot add", () => {
    fixtures.skills = [];
    showReadOnlyProviderTabAs(THIS_COMPUTER);

    expect(screen.getByText(EMPTY_STATE_LINE)).toBeTruthy();
  });

  it("draws the read-only notice for an Antigravity account whose skills are read-only", () => {
    fixtures.readOnly = true;
    showTabAs(THIS_COMPUTER);

    expect(
      screen.getByTestId("antigravity-server-skills-read-only-notice"),
    ).toBeTruthy();
  });

  it("asks for a project folder when the Project scope has none", () => {
    fixtures.projectWithNoFolder = true;
    showTabAs(THIS_COMPUTER);

    expect(screen.getByText(NO_FOLDER_LINE)).toBeTruthy();
  });
});

const TERMINAL_ACCOUNT = pinProfile({
  profileId: "ambient",
  label: "Terminal",
  kind: "ambient",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});
const MANAGED_ACCOUNT = pinProfile({
  profileId: "ag-cli",
  label: "Work Antigravity",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
  aliases: [],
  personNotice: null,
  terminalOnThisComputer: false,
  otherNames: [],
});

function accountContext(
  profiles: ProviderCliState["profiles"],
  selectedProfileId: string | null,
): AntigravityAccountTabContext {
  return {
    state: { ...skillsState(), providerId: "antigravity", profiles },
    selectedProfileId,
    removedProfiles: [],
    onSelectedProfileIdChange: () => undefined,
    onAddProfile: null,
    canAddProfile: false,
    addProfileDisabledReason: null,
    profileEnablementAvailable: false,
    profileEnablementPending: () => false,
    onSetProfileEnabled: () => undefined,
  };
}

const TERMINAL_NOTICE_ID = "antigravity-terminal-shared-scope-notice";

/** Each state of the Antigravity account bar that words a line or a note. */
const ACCOUNT_BAR_STATES = [
  {
    name: "no accounts on the computer",
    context: accountContext([], null),
    listing: "No accounts are available on this host.",
    managing: "No accounts are available on this host to configure skills.",
    terminalNote: false,
  },
  {
    name: "accounts but none selected",
    context: accountContext([MANAGED_ACCOUNT], "removed-id"),
    listing: "Select an active account above to view its skills.",
    managing: "Select an active account above to view or edit its skills.",
    terminalNote: false,
  },
  {
    name: "the Terminal account selected",
    context: accountContext([TERMINAL_ACCOUNT], null),
    listing: null,
    managing: null,
    terminalNote: true,
  },
] as const;

function showAntigravityTabAs(
  pick: EnvironmentPick,
  context: AntigravityAccountTabContext,
): void {
  useSettingsEnvironmentPickStore.setState({ pick });
  render(<ProviderSkillsTab state={context.state} accountContext={context} />);
}

describe("the Antigravity account bar on the Skills tab under Personal", () => {
  it.each(ACCOUNT_BAR_STATES)(
    "words $name as a list, with no Terminal note",
    ({ context, listing, managing }) => {
      showAntigravityTabAs(PERSONAL, context);

      if (listing !== null) expect(screen.getByText(listing)).toBeTruthy();
      if (managing !== null) expect(screen.queryByText(managing)).toBeNull();
      expect(screen.queryByTestId(TERMINAL_NOTICE_ID)).toBeNull();
    },
  );
});

describe("the Antigravity account bar on the Skills tab of a computer's own row", () => {
  it.each(ACCOUNT_BAR_STATES)(
    "words $name as managing, with the Terminal note where it applies",
    ({ context, managing, terminalNote }) => {
      showAntigravityTabAs(THIS_COMPUTER, context);

      if (managing !== null) expect(screen.getByText(managing)).toBeTruthy();
      expect(screen.queryByTestId(TERMINAL_NOTICE_ID) !== null).toBe(
        terminalNote,
      );
    },
  );
});

describe("the Antigravity account bar on the Plugins tab under Personal", () => {
  it("keeps the wording about viewing or editing", () => {
    const withoutPlugins = accountContext([MANAGED_ACCOUNT], "removed-id");
    const context = {
      ...withoutPlugins,
      state: {
        ...withoutPlugins.state,
        nativeCapabilities: {
          ...withoutPlugins.state.nativeCapabilities,
          plugins: {
            addModes: ["file-drop" as const],
            marketplaceBrowse: false,
            actionScopes: {
              list: ["global" as const],
              add: ["global" as const],
              remove: ["global" as const],
              setEnabled: ["global" as const],
            },
            traycerSessionToolsNotice: false,
            openChatsApplyNextMessage: false,
          },
        },
      },
    };
    useSettingsEnvironmentPickStore.setState({ pick: PERSONAL });

    render(
      <ProviderPluginsTab state={context.state} accountContext={context} />,
    );

    expect(
      screen.getByText(
        "Select an active account above to view or edit its plugins.",
      ),
    ).toBeTruthy();
  });
});
