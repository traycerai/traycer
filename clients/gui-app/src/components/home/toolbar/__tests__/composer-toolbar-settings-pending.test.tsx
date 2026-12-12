import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComposerTileIdProvider } from "@/components/home/composer/composer-tile-context";
import { ComposerToolbar } from "@/components/home/toolbar/composer-toolbar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostMethodSchemaVersion: () => null,
}));
vi.mock("@/hooks/auto-mode/use-auto-judge-billing", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/auto-mode/use-auto-judge-billing")
  >()),
  useAutoJudgeBilling: () => null,
}));
// No host: the model picker's catalog reads answer nothing.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock(
  "@/hooks/harnesses/use-gui-harness-catalog",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >()),
    useGuiHarnessesQueryForClient: () => ({ data: { harnesses: [] } }),
    useGuiHarnessModelsQueryForClient: () => ({ data: undefined }),
    useGuiHarnessCommandsQuery: () => ({ data: undefined }),
    useGuiHarnessCatalogForClient: () => ({ harnesses: [], models: new Map() }),
    useRefreshHarnessCatalogForClient: () => () => undefined,
  }),
);
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({ data: { providers: [] } }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined }),
}));
// The existing muted spinner, marked so a slot can be asked whether it shows it.
vi.mock("@/components/ui/agent-spinning-dots", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ui/agent-spinning-dots")
  >()),
  MutedAgentSpinner: () => <span data-testid="muted-spinner" />,
}));

function toolbarStore() {
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "composer-toolbar-settings-pending-test",
    values: {
      ultracode: false,
      permission: "full_access",
      selection: {
        harnessId: "claude",
        modelSlug: "sample-model",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
}

const store = toolbarStore();

function toolbar(state: {
  readonly settingsLocked: boolean;
  readonly settingsPending: boolean;
}) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <ComposerTileIdProvider tileId="settings-pending-tile">
          <ComposerToolbar
            presentation={false}
            store={store}
            onAttachImages={() => undefined}
            onAttachFiles={() => undefined}
            canSubmit
            attachmentPending={false}
            onSubmit={() => undefined}
            activeTurnStatus={null}
            stopDisabled={false}
            onStopTurn={null}
            composerDisabledHint={null}
            dictation={null}
            dictationPreparing={null}
            settingsLocked={state.settingsLocked}
            settingsPending={state.settingsPending}
            createProfileHostId={null}
            runTargetHostId={null}
            terminalLoginSurface={null}
            chatLineCarriesAutoMode={null}
          />
        </ComposerTileIdProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function slot(name: "access" | "model"): HTMLElement {
  return screen.getByTestId(`toolbar-item-${name}`);
}

afterEach(cleanup);

describe("ComposerToolbar while the chat's settings are pending", () => {
  it.each(["access", "model"] as const)(
    "shows the spinner in the %s slot, with no default value to read or press",
    (name) => {
      render(toolbar({ settingsLocked: false, settingsPending: true }));

      expect(within(slot(name)).getByTestId("muted-spinner")).toBeTruthy();
      const loading = within(slot(name)).getByRole("button", {
        name: name === "access" ? "Permissions" : "Model",
      });
      expect(loading).toHaveProperty("disabled", true);
      expect(loading.getAttribute("aria-busy")).toBe("true");
      expect(loading.textContent).toBe("");
    },
  );

  it("shows both pickers, enabled, once the settings are no longer pending", () => {
    const view = render(
      toolbar({ settingsLocked: false, settingsPending: true }),
    );

    view.rerender(toolbar({ settingsLocked: false, settingsPending: false }));

    expect(screen.queryByTestId("muted-spinner")).toBeNull();
    expect(screen.getByRole("button", { name: "Full access" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(screen.getByRole("button", { name: "Select model" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("still shows the permission label, disabled and without a spinner, when only settings are locked", () => {
    render(toolbar({ settingsLocked: true, settingsPending: false }));

    expect(screen.getByRole("button", { name: "Full access" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.queryByTestId("muted-spinner")).toBeNull();
  });
});
