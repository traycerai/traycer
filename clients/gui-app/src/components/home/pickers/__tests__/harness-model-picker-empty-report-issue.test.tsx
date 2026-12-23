import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { ModelRowsState } from "../harness-model-picker-empty";

function harnessEntry(
  overrides: Partial<GuiHarnessCatalogEntry>,
): GuiHarnessCatalogEntry {
  return {
    id: "claude",
    label: "Claude",
    enabled: true,
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes: ["full_access"],
    nativeAutoJudge: false,
    availabilityPending: false,
    models: [],
    modelsLoading: false,
    modelsError: null,
    ...overrides,
  };
}

function renderRowsState(
  props: Omit<
    Parameters<typeof ModelRowsState>[0],
    | "query"
    | "onClearQuery"
    | "onOpenProviderSettings"
    | "onOpenHostUpdates"
    | "onSignInProfile"
    | "onChooseAccount"
    | "onRetryModels"
  >,
): void {
  render(
    <TooltipProvider>
      {ModelRowsState({
        ...props,
        query: "",
        onClearQuery: () => undefined,
        onOpenProviderSettings: () => undefined,
        onOpenHostUpdates: () => undefined,
        onSignInProfile: null,
        onChooseAccount: null,
        onRetryModels: null,
      })}
    </TooltipProvider>,
  );
}

describe("<ModelRowsState /> catalog and model failure report actions", () => {
  afterEach(() => {
    cleanup();
    useDesktopDialogStore.setState({
      activeDialog: null,
      reportIssueAvailable: false,
      reportIssueContext: null,
      reportIssueDraftId: 0,
    });
  });

  it("hides the report action on catalog error when capability is unavailable", () => {
    renderRowsState({
      catalogLoading: false,
      catalogError: true,
      hostUnavailableLabel: null,
      hasQuery: false,
      activeProvider: null,
      rowsCount: 0,
      activeProviderState: null,
      terminalLoginSurface: null,
      runTargetHostId: null,
      onClosePicker: () => undefined,
    });

    screen.getByRole("option", { name: "Couldn't load providers" });
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
  });

  it("reports only fixed generic context for a catalog load failure", () => {
    renderRowsState({
      catalogLoading: false,
      catalogError: true,
      hostUnavailableLabel: null,
      hasQuery: false,
      activeProvider: null,
      rowsCount: 0,
      activeProviderState: null,
      terminalLoginSurface: null,
      runTargetHostId: null,
      onClosePicker: () => undefined,
    });

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));

    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Couldn't load providers",
        message: "The harness/provider catalog could not be loaded.",
        code: null,
        source: "Model picker",
      },
    });
  });

  it("keeps the report button outside the disabled option row so it stays independently accessible", () => {
    renderRowsState({
      catalogLoading: false,
      catalogError: true,
      hostUnavailableLabel: null,
      hasQuery: false,
      activeProvider: null,
      rowsCount: 0,
      activeProviderState: null,
      terminalLoginSurface: null,
      runTargetHostId: null,
      onClosePicker: () => undefined,
    });

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    const reportButton = screen.getByRole("button", { name: "Report issue" });

    // A `role="option"` element's descendants are flattened/disabled by
    // assistive tech, so the action must not be nested inside the
    // `aria-disabled="true"` option row - only a sibling of it.
    expect(reportButton.closest('[role="option"]')).toBeNull();
    expect(reportButton.closest('[aria-disabled="true"]')).toBeNull();
    expect(reportButton.hasAttribute("disabled")).toBe(false);
    // The option row itself is still present, describing the same failure.
    expect(
      screen.getByRole("option", { name: "Couldn't load providers" }),
    ).toBeTruthy();
  });

  it("reports only fixed generic context for a selected-provider model load failure, never the raw host message", () => {
    const provider = harnessEntry({
      modelsError: new HostRpcError({
        code: "RPC_ERROR",
        message: "secret-token-should-never-render /Users/hostile/path",
        requestId: "req-1",
        method: "agent.gui.listModels",
        fatalDetails: null,
      }),
    });
    renderRowsState({
      catalogLoading: false,
      catalogError: false,
      hostUnavailableLabel: null,
      hasQuery: false,
      activeProvider: provider,
      rowsCount: 0,
      activeProviderState: null,
      terminalLoginSurface: null,
      runTargetHostId: null,
      onClosePicker: () => undefined,
    });

    // The raw host reason is still shown to the user inline (existing UX) -
    // only the report context must stay generic.
    screen.getByRole("option", {
      name: "secret-token-should-never-render /Users/hostile/path",
    });
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));

    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Couldn't load models",
        message: "Models for the selected provider could not be loaded.",
        code: null,
        source: "Model picker",
      },
    });
    const context = useDesktopDialogStore.getState().reportIssueContext;
    expect(JSON.stringify(context)).not.toContain("secret-token");
    expect(JSON.stringify(context)).not.toContain("/Users/hostile/path");
  });

  it("does not surface a report action for benign empty/no-model states", () => {
    renderRowsState({
      catalogLoading: false,
      catalogError: false,
      hostUnavailableLabel: null,
      hasQuery: false,
      activeProvider: null,
      rowsCount: 0,
      activeProviderState: null,
      terminalLoginSurface: null,
      runTargetHostId: null,
      onClosePicker: () => undefined,
    });
    screen.getByRole("option", { name: "No models available" });
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    cleanup();
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    renderRowsState({
      catalogLoading: true,
      catalogError: false,
      hostUnavailableLabel: null,
      hasQuery: false,
      activeProvider: null,
      rowsCount: 0,
      activeProviderState: null,
      terminalLoginSurface: null,
      runTargetHostId: null,
      onClosePicker: () => undefined,
    });
    screen.getByRole("option", { name: "Loading models" });
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
  });

  it("does not surface a report action for the missing-API-key CTA", () => {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    const provider = harnessEntry({
      available: false,
      requiresApiKey: true,
    });
    renderRowsState({
      catalogLoading: false,
      catalogError: false,
      hostUnavailableLabel: null,
      hasQuery: false,
      activeProvider: provider,
      rowsCount: 0,
      activeProviderState: null,
      terminalLoginSurface: null,
      runTargetHostId: null,
      onClosePicker: () => undefined,
    });

    screen.getByRole("button", { name: "Add API key" });
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
  });

  it("shows host availability instead of a generic catalog failure while the endpoint is absent", () => {
    renderRowsState({
      catalogLoading: false,
      catalogError: true,
      hostUnavailableLabel: "This device is starting",
      hasQuery: false,
      activeProvider: null,
      rowsCount: 0,
      activeProviderState: null,
      terminalLoginSurface: null,
      runTargetHostId: null,
      onClosePicker: () => undefined,
    });

    screen.getByRole("option", { name: "This device is starting" });
    expect(screen.queryByText("Couldn't load providers")).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
  });
});

describe("<ModelRowsState /> refusal rows for the browsed account", () => {
  afterEach(() => {
    cleanup();
    useDesktopDialogStore.setState({ reportIssueAvailable: false });
  });

  const MISSING = "That profile no longer exists. Choose a profile.";
  const NOT_READY =
    "The selected provider profile is not ready yet. Try again shortly.";

  interface Callbacks {
    readonly onSignInProfile: (() => void) | null;
    readonly onChooseAccount: (() => void) | null;
    readonly onRetryModels: (() => void) | null;
  }

  function renderRefusal(
    code: HostRpcError["code"],
    message: string,
    callbacks: Callbacks,
  ): void {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    render(
      <TooltipProvider>
        {ModelRowsState({
          catalogLoading: false,
          catalogError: false,
          hostUnavailableLabel: null,
          hasQuery: false,
          query: "",
          onClearQuery: () => undefined,
          activeProvider: harnessEntry({
            modelsError: new HostRpcError({
              code,
              message,
              requestId: "req-1",
              method: "agent.gui.listModels",
              fatalDetails: null,
            }),
          }),
          rowsCount: 0,
          activeProviderState: null,
          terminalLoginSurface: null,
          runTargetHostId: null,
          onClosePicker: () => undefined,
          onOpenProviderSettings: () => undefined,
          onOpenHostUpdates: () => undefined,
          ...callbacks,
        })}
      </TooltipProvider>,
    );
  }

  const cases: ReadonlyArray<{
    readonly code: HostRpcError["code"];
    readonly message: string;
    readonly button: string;
    readonly callback: keyof Callbacks;
  }> = [
    {
      code: "signed-out-by-person",
      message: "Needs a sign-in",
      button: "Sign in",
      callback: "onSignInProfile",
    },
    {
      code: "removed-by-person",
      message: 'No profile "p-1" is registered for provider "claude".',
      button: "Choose a profile",
      callback: "onChooseAccount",
    },
    {
      code: "PROFILE_NOT_FOUND",
      message: MISSING,
      button: "Choose a profile",
      callback: "onChooseAccount",
    },
    {
      code: "PROFILE_DISABLED",
      message: "Profile disabled — enable it or choose another profile",
      button: "Choose a profile",
      callback: "onChooseAccount",
    },
    {
      code: "PROFILE_NOT_INHERITED",
      message:
        "The source account could not be inherited on this computer. Select a profile explicitly.",
      button: "Choose a profile",
      callback: "onChooseAccount",
    },
    {
      code: "E_INVALID_ARGUMENT",
      message: MISSING,
      button: "Choose a profile",
      callback: "onChooseAccount",
    },
    {
      code: "E_INVALID_ARGUMENT",
      message: NOT_READY,
      button: "Retry",
      callback: "onRetryModels",
    },
    {
      code: "RPC_ERROR",
      message: "Was removed",
      button: "Choose a profile",
      callback: "onChooseAccount",
    },
    {
      code: "PROFILE_NOT_READY",
      message: NOT_READY,
      button: "Retry",
      callback: "onRetryModels",
    },
    {
      code: "RPC_ERROR",
      message: NOT_READY,
      button: "Retry",
      callback: "onRetryModels",
    },
  ];

  it.each(cases)(
    "gives $code its $button button and no report icon",
    ({ code, message, button, callback }) => {
      const handlers = {
        onSignInProfile: vi.fn(),
        onChooseAccount: vi.fn(),
        onRetryModels: vi.fn(),
      };
      renderRefusal(code, message, handlers);

      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: button }));

      for (const [name, handler] of Object.entries(handlers)) {
        expect(handler).toHaveBeenCalledTimes(name === callback ? 1 : 0);
      }
    },
  );

  // One code per button: every refusal with a null callback takes the same branch.
  it.each(
    cases.filter((refusal) =>
      [
        "signed-out-by-person",
        "PROFILE_NOT_FOUND",
        "PROFILE_NOT_READY",
      ].includes(refusal.code),
    ),
  )(
    "shows the $code sentence with no button and no report icon when its callback is null",
    ({ code, message }) => {
      renderRefusal(code, message, {
        onSignInProfile: null,
        onChooseAccount: null,
        onRetryModels: null,
      });

      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Choose a profile" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );

  it.each([
    ["E_INVALID_ARGUMENT", "Something else went wrong"],
    ["RPC_ERROR", "Something else went wrong"],
    ["RPC_ERROR", ""],
  ] as const)(
    "keeps the report row for %s with the message %j",
    (code, message) => {
      renderRefusal(code, message, {
        onSignInProfile: () => undefined,
        onChooseAccount: () => undefined,
        onRetryModels: () => undefined,
      });

      screen.getByRole("button", { name: "Report issue" });
      expect(
        screen.queryByRole("button", { name: "Choose a profile" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );
});
