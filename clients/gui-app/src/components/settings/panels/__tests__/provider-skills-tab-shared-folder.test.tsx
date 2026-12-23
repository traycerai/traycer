import type { ProviderSkill } from "@traycer/protocol/host/provider-native-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { ProviderSkillsTab } from "@/components/settings/panels/provider-skills-tab";

const shared = vi.hoisted(() => ({
  hostRunsEnvironments: true as boolean | null,
  skills: [] as ProviderSkill[],
}));

vi.mock("../use-skill-environment-route", () => ({
  useSkillEnvironmentRoute: () => ({
    hostRunsEnvironments: shared.hostRunsEnvironments,
  }),
}));

vi.mock("@/components/settings/panels/use-provider-native-scope", async () => {
  const { GLOBAL_ONLY_NATIVE_SCOPE } =
    await import("@/components/settings/panels/__tests__/provider-native-scope-test-mocks");
  return {
    useProviderNativeScope: () => GLOBAL_ONLY_NATIVE_SCOPE,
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
          list: ["global"],
          add: ["global"],
          create: ["global"],
          import: ["global"],
          remove: ["global"],
          inspect: ["global"],
          edit: ["global"],
          update: ["global"],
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
  shared.skills = [HAND_PLACED, OWN];
});

afterEach(() => {
  cleanup();
});

function openRow(name: string): HTMLElement {
  fireEvent.click(screen.getByRole("button", { name }));
  return screen.getByRole("dialog");
}

describe("a shared folder's skill on a host that runs environments", () => {
  it("offers no edit, update or remove, and says what to do instead", () => {
    render(<ProviderSkillsTab state={state()} />);

    const dialog = within(openRow("Open hand-placed (Shared)"));

    expect(dialog.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      dialog.queryByRole("button", { name: /Update from source/ }),
    ).toBeNull();
    expect(
      dialog.queryByRole("button", { name: "Delete skill from disk…" }),
    ).toBeNull();
    expect(dialog.getByText(/Traycer reads this folder/)).toBeDefined();
  });

  it("leaves a provider's own skill its edit and remove", () => {
    shared.skills = [OWN];

    render(<ProviderSkillsTab state={state()} />);

    const dialog = within(openRow("Open own (Cursor)"));
    expect(dialog.getByText("Cursor")).toBeDefined();
    expect(dialog.getByRole("button", { name: "Edit" })).toBeDefined();
    expect(
      dialog.getByRole("button", { name: "Delete skill from disk…" }),
    ).toBeDefined();
  });
});

const PERSONAL_OWNER_SOURCE: ConfigurationSource = {
  kind: "pool",
  configuration: "personal",
  environmentId: "env-personal",
  roomId: "room-personal",
  providerHandle: null,
  effectiveRole: "owner",
};
const VIEWER_SOURCE: ConfigurationSource = {
  kind: "pool",
  configuration: "team",
  environmentId: "env-team",
  roomId: "room-team",
  providerHandle: null,
  effectiveRole: "viewer",
};

describe("a shared folder's skill under Personal", () => {
  it("shows its path and says Traycer only reads that folder", () => {
    render(
      <ConfigurationSourceContext.Provider value={PERSONAL_OWNER_SOURCE}>
        <ProviderSkillsTab state={state()} />
      </ConfigurationSourceContext.Provider>,
    );

    const dialog = within(openRow("Open hand-placed (Shared)"));

    expect(dialog.getByText(HAND_PLACED.path)).toBeDefined();
    expect(dialog.getByText(/Traycer reads this folder/)).toBeDefined();
  });
});

describe("a shared folder's skill for a viewer", () => {
  it("shows its path and no sentence about managing it elsewhere", () => {
    render(
      <ConfigurationSourceContext.Provider value={VIEWER_SOURCE}>
        <ProviderSkillsTab state={state()} />
      </ConfigurationSourceContext.Provider>,
    );

    const dialog = within(openRow("Open hand-placed (Shared)"));

    expect(dialog.getByText(HAND_PLACED.path)).toBeDefined();
    expect(dialog.queryByText(/Traycer reads this folder/)).toBeNull();
  });
});

describe("a shared folder's skill on a host from before environments", () => {
  beforeEach(() => {
    shared.hostRunsEnvironments = false;
  });

  it("keeps its edit and remove, and the composer offers today's Every provider", () => {
    render(<ProviderSkillsTab state={state()} />);

    const dialog = within(openRow("Open hand-placed (Shared)"));
    expect(dialog.getByRole("button", { name: "Edit" })).toBeDefined();
    expect(
      dialog.getByRole("button", { name: "Delete skill from disk…" }),
    ).toBeDefined();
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
  });

  it("offers a composer with a single audience: no Every provider and no environment", () => {
    render(<ProviderSkillsTab state={state()} />);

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
    expect(
      dialog.queryByRole("button", { name: "Delete skill from disk…" }),
    ).toBeNull();
    expect(dialog.getByText("This host is still connecting.")).toBeDefined();
    expect(dialog.queryByText(/Traycer reads this folder/)).toBeNull();
  });
});
