import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ArtifactVersionSettingsCommandResponse,
  ArtifactVersionSettingsGetResponse,
} from "@traycer/protocol/host/epic/artifact-versions";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";

interface MutationConfig {
  readonly method: string;
  readonly onSuccess?: (
    data: Readonly<Record<string, unknown>>,
    variables: Readonly<Record<string, unknown>>,
  ) => void;
}

const state = vi.hoisted(() => ({
  queryHasData: true,
  supportedMethods: new Set<string>(),
  supportCalls: [] as string[],
  mutationCalls: [] as Array<{
    readonly method: string;
    readonly variables: Readonly<Record<string, unknown>>;
  }>,
  mutationOnSuccessByMethod: new Map<
    string,
    (
      data: Readonly<Record<string, unknown>>,
      variables: Readonly<Record<string, unknown>>,
    ) => void
  >(),
  snapshot: {
    settings: {
      enabled: true,
      retentionDays: 30,
      maxVersionsPerArtifact: 100,
      maxBytesPerArtifact: 16 * 1024 * 1024,
    },
  } satisfies ArtifactVersionSettingsGetResponse,
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: (_hostId: string | null, method: string) => {
    state.supportCalls.push(method);
    return state.supportedMethods.has(method);
  },
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: () => ({
    data: state.queryHasData ? state.snapshot : undefined,
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/host/use-host-scoped-mutation", () => ({
  useHostScopedMutationForClient: (_client: null, config: MutationConfig) => {
    if (config.onSuccess !== undefined) {
      state.mutationOnSuccessByMethod.set(config.method, config.onSuccess);
    }
    return {
      isPending: false,
      mutate: (variables: Readonly<Record<string, unknown>>) => {
        state.mutationCalls.push({ method: config.method, variables });
      },
    };
  },
}));

import { ArtifactVersionSettingsSection } from "../artifact-version-settings-section";

const SETTINGS_METHODS = [
  "epic.artifactVersionSettings.get",
  "epic.artifactVersionSettings.setEnabled",
  "epic.artifactVersionSettings.setRetentionPolicy",
  "epic.artifactVersionSettings.clearHistory",
] as const;

function renderSettings(): void {
  render(
    <ArtifactVersionSettingsSection client={null} hostId="host-a" enabled />,
  );
}

describe("<ArtifactVersionSettingsSection />", () => {
  beforeEach(() => {
    state.queryHasData = true;
    state.supportedMethods = new Set(SETTINGS_METHODS);
    state.supportCalls = [];
    state.mutationCalls = [];
    state.mutationOnSuccessByMethod = new Map();
    state.snapshot = {
      settings: {
        enabled: true,
        retentionDays: 30,
        maxVersionsPerArtifact: 100,
        maxBytesPerArtifact: 16 * 1024 * 1024,
      },
    };
  });

  afterEach(() => {
    cleanup();
  });

  it("stays hidden unless every settings command was negotiated", () => {
    state.supportedMethods.delete("epic.artifactVersionSettings.clearHistory");

    renderSettings();

    expect(state.supportCalls).toEqual(SETTINGS_METHODS);
    expect(screen.queryByTestId("artifact-version-settings")).toBeNull();
  });

  it("opens the clear confirmation", () => {
    renderSettings();

    fireEvent.click(
      screen.getByRole("button", { name: "Clear version history…" }),
    );

    expect(
      screen.getByRole("heading", { name: "Clear version history?" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Every saved version is removed from this host and, on a Sync plan, from the cloud. Undo for agent turns is unaffected. This cannot be undone.",
      ),
    ).toBeTruthy();
    expect(state.mutationCalls).toEqual([]);
  });

  it("explains each destructive settings confirmation before mutation", () => {
    renderSettings();

    fireEvent.click(
      screen.getByRole("switch", { name: "Capture artifact versions" }),
    );
    expect(
      screen.getByRole("heading", { name: "Turn off version history?" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Edits made while history is off are never recoverable\./u,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/Existing saved versions remain available\./u),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.change(screen.getByLabelText("Days"), {
      target: { value: "7" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save retention" }));
    expect(
      screen.getByRole("heading", {
        name: "Delete versions beyond the new limits?",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Versions beyond the new limits will be deleted immediately. This cannot be undone.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(
      screen.getByRole("button", { name: "Clear version history…" }),
    );
    expect(
      screen.getByRole("heading", { name: "Clear version history?" }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Every saved version is removed from this host and, on a Sync plan, from the cloud. Undo for agent turns is unaffected. This cannot be undone.",
      ),
    ).toBeTruthy();
    expect(state.mutationCalls).toEqual([]);
  });

  it("keeps a non-mebibyte host byte cap when only days change", () => {
    state.snapshot = {
      ...state.snapshot,
      settings: {
        ...state.snapshot.settings,
        maxBytesPerArtifact: 1_500_000,
      },
    };

    renderSettings();

    fireEvent.change(screen.getByLabelText("Days"), {
      target: { value: "14" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save retention" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Delete versions and save" }),
    );

    expect(state.mutationCalls).toEqual([
      {
        method: "epic.artifactVersionSettings.setRetentionPolicy",
        variables: {
          retentionDays: 14,
          maxVersionsPerArtifact: 100,
          maxBytesPerArtifact: 1_500_000,
        },
      },
    ]);
  });

  it("uses the three narrow settings commands", () => {
    renderSettings();

    fireEvent.click(
      screen.getByRole("switch", { name: "Capture artifact versions" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));

    fireEvent.change(screen.getByLabelText("Days"), {
      target: { value: "7" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save retention" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Delete versions and save" }),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Clear version history…" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear history" }));

    expect(state.mutationCalls).toEqual([
      {
        method: "epic.artifactVersionSettings.setEnabled",
        variables: { enabled: false },
      },
      {
        method: "epic.artifactVersionSettings.setRetentionPolicy",
        variables: {
          retentionDays: 7,
          maxVersionsPerArtifact: 100,
          maxBytesPerArtifact: 16 * 1024 * 1024,
        },
      },
      {
        method: "epic.artifactVersionSettings.clearHistory",
        variables: {},
      },
    ]);
  });

  it("shows command results while deferring fields to a later query result", () => {
    const { rerender } = render(
      <ArtifactVersionSettingsSection client={null} hostId="host-a" enabled />,
    );

    fireEvent.change(screen.getByLabelText("Days"), {
      target: { value: "7" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save retention" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Delete versions and save" }),
    );

    const onSuccess = state.mutationOnSuccessByMethod.get(
      "epic.artifactVersionSettings.setRetentionPolicy",
    );
    if (onSuccess === undefined) {
      throw new Error("setRetentionPolicy mutation never registered onSuccess");
    }
    const commandResponse = {
      settings: {
        enabled: true,
        retentionDays: 7,
        maxVersionsPerArtifact: 100,
        maxBytesPerArtifact: 16 * 1024 * 1024,
      },
      effects: {
        captureStopped: false,
        captureResumed: false,
        driftEpicIds: [],
        observationsPruned: 3,
        contentRowsPruned: 3,
        blobsDeleted: 1,
        bytesDeleted: 512 * 1024,
      },
    } satisfies ArtifactVersionSettingsCommandResponse;
    act(() => {
      onSuccess(commandResponse, {
        retentionDays: 7,
        maxVersionsPerArtifact: 100,
        maxBytesPerArtifact: 16 * 1024 * 1024,
      });
    });

    expect(
      screen.getByText(/3 observations pruned; 512\.0 KB reclaimed\./u),
    ).toBeTruthy();

    state.snapshot = {
      settings: {
        enabled: true,
        retentionDays: 21,
        maxVersionsPerArtifact: 250,
        maxBytesPerArtifact: 32 * 1024 * 1024,
      },
    };
    rerender(
      <ArtifactVersionSettingsSection client={null} hostId="host-a" enabled />,
    );

    expect(screen.getByLabelText<HTMLInputElement>("Days").value).toBe("21");
    expect(screen.getByLabelText<HTMLInputElement>("Versions").value).toBe(
      "250",
    );
    expect(screen.getByLabelText<HTMLInputElement>("MB").value).toBe("32");
    expect(
      screen.getByText(/3 observations pruned; 512\.0 KB reclaimed\./u),
    ).toBeTruthy();
  });

  it("does not show a completed mutation from the previously selected host", () => {
    const { rerender } = render(
      <ArtifactVersionSettingsSection client={null} hostId="host-a" enabled />,
    );
    const onSuccess = state.mutationOnSuccessByMethod.get(
      "epic.artifactVersionSettings.setRetentionPolicy",
    );
    if (onSuccess === undefined) {
      throw new Error("setRetentionPolicy mutation never registered onSuccess");
    }
    const commandResponse = {
      ...state.snapshot,
      effects: {
        captureStopped: false,
        captureResumed: false,
        driftEpicIds: [],
        observationsPruned: 3,
        contentRowsPruned: 3,
        blobsDeleted: 1,
        bytesDeleted: 512 * 1024,
      },
    } satisfies ArtifactVersionSettingsCommandResponse;
    state.queryHasData = false;
    rerender(
      <ArtifactVersionSettingsSection client={null} hostId="host-b" enabled />,
    );
    act(() => onSuccess(commandResponse, {}));

    expect(screen.getByText("Loading version history settings…")).toBeTruthy();
    expect(screen.queryByText(/3 observations pruned/u)).toBeNull();
  });

  it("does not carry an open confirmation to a newly selected host", () => {
    const { rerender } = render(
      <ArtifactVersionSettingsSection client={null} hostId="host-a" enabled />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Clear version history…" }),
    );
    expect(
      screen.getByRole("heading", { name: "Clear version history?" }),
    ).toBeTruthy();

    rerender(
      <ArtifactVersionSettingsSection client={null} hostId="host-b" enabled />,
    );

    expect(
      screen.queryByRole("heading", { name: "Clear version history?" }),
    ).toBeNull();
    expect(state.mutationCalls).toEqual([]);
  });

  it("discards history-clear consent when edit access is lost", () => {
    const tree = (role: "editor" | "viewer") => (
      <ConfigurationSourceContext.Provider value={teamConfigSource(role)}>
        <ArtifactVersionSettingsSection client={null} hostId="host-a" enabled />
      </ConfigurationSourceContext.Provider>
    );
    const view = render(tree("editor"));
    fireEvent.click(
      screen.getByRole("button", { name: "Clear version history…" }),
    );
    screen.getByRole("heading", { name: "Clear version history?" });

    view.rerender(tree("viewer"));
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(tree("editor"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(state.mutationCalls).toEqual([]);
  });

  it("does not carry edited retention values to a newly selected host", () => {
    const { rerender } = render(
      <ArtifactVersionSettingsSection client={null} hostId="host-a" enabled />,
    );
    fireEvent.change(screen.getByLabelText("Days"), {
      target: { value: "7" },
    });
    expect(screen.getByLabelText<HTMLInputElement>("Days").value).toBe("7");

    rerender(
      <ArtifactVersionSettingsSection client={null} hostId="host-b" enabled />,
    );

    expect(screen.getByLabelText<HTMLInputElement>("Days").value).toBe("30");
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Save retention",
      }).disabled,
    ).toBe(true);
    expect(state.mutationCalls).toEqual([]);
  });
});
