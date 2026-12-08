import type {
  ProviderNativeScope,
  ProviderSkill,
} from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderSkillsTab } from "@/components/settings/panels/provider-skills-tab";

const shared = vi.hoisted(() => ({
  hostRunsEnvironments: true as boolean | null,
  skills: [] as ProviderSkill[],
  scope: "global" as ProviderNativeScope,
  promotions: [] as Array<{ scope: string; name: string }>,
  importDialogs: [] as string[],
  importTargets: [] as unknown[],
  served: { environmentId: "env_me", name: "Personal", team: false } as {
    environmentId: string;
    name: string;
    team: boolean;
  } | null,
}));

// The tab reads the providers list for an Antigravity account's selection
// (`useAntigravityAccountSelection`); these providers have none to read.
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({ data: undefined }),
}));

vi.mock("../use-skill-environment-route", () => ({
  useSkillEnvironmentRoute: () => ({
    hostRunsEnvironments: shared.hostRunsEnvironments,
    served: shared.served,
    hostClient: null,
    writing: false,
    write: () => Promise.resolve(null),
  }),
}));
vi.mock("@/hooks/environment/use-served-environment-row", () => ({
  useMayChangeServedEnvironment: () => true,
}));

vi.mock("@/components/settings/panels/use-provider-native-scope", async () => {
  const { GLOBAL_ONLY_NATIVE_SCOPE } =
    await import("@/components/settings/panels/__tests__/provider-native-scope-test-mocks");
  return {
    useProviderNativeScope: () => ({
      ...GLOBAL_ONLY_NATIVE_SCOPE,
      effectiveScope: shared.scope,
    }),
  };
});
vi.mock("@/hooks/providers/use-providers-skills-list-query", () => ({
  useProvidersSkillsList: () => ({
    data: { skills: shared.skills },
    isLoading: false,
    isPending: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@/hooks/providers/use-providers-skills-mutate-mutation", () => ({
  useProvidersSkillsMutate: () => ({
    mutate: vi.fn(),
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
      content: "---\nname: hand-placed\n---\n\nbody\n",
      truncated: false,
      error: null,
    },
    isPending: false,
    isError: false,
    error: null,
  }),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => ({ major: 1, minor: 3 }),
}));
vi.mock("@/hooks/providers/use-providers-promote-to-personal-mutation", () => ({
  useProvidersPromoteToPersonal: () => ({
    isPending: false,
    mutate: (request: { scope: string; name: string }) => {
      shared.promotions.push({ scope: request.scope, name: request.name });
    },
  }),
}));
vi.mock(
  "@/components/settings/environment/configuration-source-boundary",
  () => ({
    ConfigurationSourceBoundary: (props: {
      target: unknown;
      children: React.ReactNode;
    }) => {
      shared.importTargets.push(props.target);
      return props.children;
    },
  }),
);
vi.mock(
  "@/components/settings/environment/environment-skill-import-dialog",
  () => ({
    EnvironmentSkillImportDialog: (props: { initialSource: string }) => {
      shared.importDialogs.push(props.initialSource);
      return <div data-testid="environment-import" />;
    },
  }),
);

const HAND_PLACED: ProviderSkill = {
  name: "hand-placed",
  description: null,
  path: "/Users/dev/.agents/skills/hand-placed",
  source: "shared",
  origin: "Imported from owner/repo",
};
const OWN: ProviderSkill = {
  name: "own",
  description: null,
  path: "/Users/dev/.cursor/skills/own",
  source: "provider",
  origin: null,
};

function state(): ProviderCliState {
  return {
    providerId: "cursor",
    enabled: true,
    disabledBy: null,
    nativeCapabilities: {
      supportedTabs: ["skills"],
      mcp: null,
      plugins: null,
      skills: {
        actionScopes: {
          list: ["global", "project"],
          add: ["global", "project"],
          create: ["global", "project"],
          import: ["global", "project"],
          remove: ["global", "project"],
          inspect: ["global", "project"],
          edit: ["global", "project"],
          update: ["global", "project"],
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

beforeEach(() => {
  shared.hostRunsEnvironments = true;
  shared.importTargets = [];
  shared.served = { environmentId: "env_me", name: "Personal", team: false };
  shared.skills = [HAND_PLACED, OWN];
  shared.scope = "global";
  shared.promotions = [];
  shared.importDialogs = [];
});

afterEach(cleanup);

function openRow(name: string): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.getByRole("dialog");
}

describe("a shared folder's skill on a host that runs environments", () => {
  it("keeps the Shared badge and promotes through the existing flow, at global scope", () => {
    render(<ProviderSkillsTab state={state()} />);

    expect(
      screen.getByRole("button", { name: "Open hand-placed (Shared)" }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add to Personal" }));

    expect(shared.promotions).toEqual([
      { scope: "global", name: "hand-placed" },
    ]);
  });

  it("names the team a team-bound host serves on the promote", () => {
    shared.served = { environmentId: "env_acme", name: "Acme", team: true };

    render(<ProviderSkillsTab state={state()} />);

    expect(screen.getByRole("button", { name: "Add to Acme" })).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Add to Personal" }),
    ).toBeNull();
    const dialog = within(openRow("Open hand-placed (Shared)"));
    expect(dialog.getByText(/or add it to Acme\./)).toBeDefined();
  });

  it("offers no promote at project scope, which the host refuses", () => {
    shared.scope = "project";

    render(<ProviderSkillsTab state={state()} />);

    expect(
      screen.queryByRole("button", { name: "Add to Personal" }),
    ).toBeNull();
  });

  it("names no destination in the reason at project scope, where there is no promote", () => {
    shared.scope = "project";

    render(<ProviderSkillsTab state={state()} />);

    const dialog = within(openRow("Open hand-placed (Shared)"));
    expect(dialog.getByText(/whatever put it there\.$/)).toBeDefined();
    expect(dialog.queryByText(/or add it to/)).toBeNull();
  });

  it("offers no edit, update or remove, and says what to do instead", () => {
    render(<ProviderSkillsTab state={state()} />);

    const dialog = within(openRow("Open hand-placed (Shared)"));

    expect(dialog.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      dialog.queryByRole("button", { name: /Update from source/ }),
    ).toBeNull();
    expect(dialog.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(dialog.getByText(/Traycer reads this folder/)).toBeDefined();
  });

  it("leaves a provider's own skill its edit and remove, and no promote", () => {
    shared.skills = [OWN];

    render(<ProviderSkillsTab state={state()} />);

    expect(
      screen.queryByRole("button", { name: "Add to Personal" }),
    ).toBeNull();
    const dialog = within(openRow("Open own (Cursor only)"));
    expect(dialog.getByRole("button", { name: "Edit" })).toBeDefined();
    expect(dialog.getByRole("button", { name: "Remove" })).toBeDefined();
  });

  it("carries an import's source from the composer to the environment's import", () => {
    render(<ProviderSkillsTab state={state()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(screen.getByLabelText(/^Personal/));
    fireEvent.change(screen.getByLabelText("Skill source"), {
      target: { value: "owner/repo" },
    });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Add skill",
      }),
    );

    expect(screen.getByTestId("environment-import")).toBeDefined();
    expect(shared.importDialogs).toContain("owner/repo");
    expect(shared.importTargets).toContainEqual({ kind: "personal" });
    expect(screen.queryByLabelText(/^Personal/)).toBeNull();
  });

  it("imports into the team a team-bound host serves", () => {
    shared.served = { environmentId: "env_acme", name: "Acme", team: true };
    render(<ProviderSkillsTab state={state()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    fireEvent.click(screen.getByLabelText(/^Acme/));
    fireEvent.change(screen.getByLabelText("Skill source"), {
      target: { value: "owner/repo" },
    });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Add skill",
      }),
    );

    expect(shared.importTargets).toContainEqual({
      kind: "team",
      environmentId: "env_acme",
    });
  });
});

describe("a shared folder's skill on a host from before environments", () => {
  beforeEach(() => {
    shared.hostRunsEnvironments = false;
  });

  it("keeps its edit and remove, and the composer offers today's Every provider", () => {
    render(<ProviderSkillsTab state={state()} />);

    expect(
      screen.queryByRole("button", { name: "Add to Personal" }),
    ).toBeNull();
    const dialog = within(openRow("Open hand-placed (Shared)"));
    expect(dialog.getByRole("button", { name: "Edit" })).toBeDefined();
    expect(dialog.getByRole("button", { name: "Remove" })).toBeDefined();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));

    expect(screen.getByRole("radio", { name: /Every provider/ })).toBeDefined();
    expect(screen.getByRole("radio", { name: /Cursor only/ })).toBeDefined();
    expect(screen.queryByLabelText(/^Personal/)).toBeNull();
  });
});

describe("a shared folder's skill on a host not yet known", () => {
  beforeEach(() => {
    shared.hostRunsEnvironments = null;
    shared.served = null;
  });

  it("offers no promote, and the composer offers a single audience: no Every provider and no environment", () => {
    render(<ProviderSkillsTab state={state()} />);

    expect(
      screen.queryByRole("button", { name: "Add to Personal" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));

    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.queryAllByRole("radio")).toEqual([]);
    expect(screen.queryByLabelText(/^Personal/)).toBeNull();
  });

  it("offers no edit, update or remove, and says the host is still connecting", () => {
    render(<ProviderSkillsTab state={state()} />);

    const dialog = within(openRow("Open hand-placed (Shared)"));

    expect(dialog.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      dialog.queryByRole("button", { name: /Update from source/ }),
    ).toBeNull();
    expect(dialog.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(dialog.getByText("This host is still connecting.")).toBeDefined();
    expect(dialog.queryByText(/Traycer reads this folder/)).toBeNull();
  });
});
