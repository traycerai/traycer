import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderTerminalLoginScopeSupport } from "@/hooks/providers/use-provider-terminal-login-scope-support";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { providerSignedOutMessage } from "@traycer/protocol/host/provider-display";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type { GuiHarnessCatalogEntry } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { ModelRowsState } from "../harness-model-picker-empty";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  // The host's negotiated `providers.startTerminalLogin` major, which decides
  // whether the LANDING action can be sent at all. `"supported"` here is the
  // modern host; the gate's own rules live in
  // `use-provider-terminal-login-scope-support.test.tsx`.
  scopeSupported: {
    current: "supported",
  },
}));

vi.mock("@/hooks/providers/use-provider-terminal-login-scope-support", () => ({
  useProviderTerminalLoginScopeSupported: () => mocks.scopeSupported.current,
}));

function setScopeSupport(value: ProviderTerminalLoginScopeSupport): void {
  mocks.scopeSupported.current = value;
}

vi.mock("@/hooks/providers/use-landing-provider-terminal-login", () => ({
  useLandingProviderStartTerminalLogin: () => ({
    start: mocks.start,
    isPending: false,
    // The sandbox refusal has its own suite
    // (`provider-setup-terminal-action.test.tsx`).
  }),
}));

// Mirrors the fixture shape in `harness-model-picker-empty-report-issue.test.tsx`
// (kept local rather than imported since that file does not export it).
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

function modelRowsStateFixture(
  props: Omit<
    Parameters<typeof ModelRowsState>[0],
    | "query"
    | "onClearQuery"
    | "onOpenHostUpdates"
    | "onSignInProfile"
    | "onChooseAccount"
    | "onRetryModels"
  >,
) {
  return ModelRowsState({
    ...props,
    query: "",
    onClearQuery: () => undefined,
    onOpenHostUpdates: () => undefined,
    onSignInProfile: null,
    onChooseAccount: null,
    onRetryModels: null,
  });
}

// The `providers.list` row for `providerId`, carrying a `loginCapability` that
// declares terminal-login support - this is what gates the setup CTA now,
// not the guidance table alone (see `resolveProviderTerminalSetup`).
function terminalLoginCapableState(
  providerId: ProviderId,
  oauthArgs: ReadonlyArray<string>,
): ProviderCliState {
  return {
    providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: {
      oauthArgs: [...oauthArgs],
      token: null,
      codePaste: null,
      terminalLogin: {},
      remoteSafe: null,
      selfOpensBrowser: null,
    },
    availabilityPending: false,
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles: [],
  };
}

// A runnable candidate, so `providerHostBlock` reads null and the CTA's
// button/placement is decided by the SURFACE/capability facts these tests
// are actually about, not by whether the CLI is even on this host.
function withRunnableCandidate(state: ProviderCliState): ProviderCliState {
  return {
    ...state,
    candidates: [
      {
        kind: "bundled",
        path: "/opt/traycer/resources/providers/" + state.providerId,
        version: "1.0.0",
        available: true,
        versionPending: false,
      },
    ],
  };
}

function catalogErrorFor(message: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message,
    requestId: "req-1",
    method: "agent.gui.listModels",
    fatalDetails: null,
  });
}

describe("<ModelRowsState /> provider setup CTA (reasonix)", () => {
  afterEach(() => {
    cleanup();
    useDesktopDialogStore.setState({
      activeDialog: null,
      reportIssueAvailable: false,
      reportIssueContext: null,
      reportIssueDraftId: 0,
    });
    mocks.start.mockClear();
    setScopeSupport("supported");
    useProvidersFocusStore.getState().clearFocusHarnessId();
    useProvidersFocusStore.getState().clearFocusTab();
  });

  it.each([
    { id: "kiro", label: "Kiro" },
    { id: "droid", label: "Droid" },
    { id: "openrouter", label: "OpenRouter" },
    { id: "huggingface", label: "Hugging Face" },
  ] as const)(
    "routes a missing $label binary to CLI settings",
    ({ id, label }) => {
      const onOpenProviderSettings = vi.fn();
      render(
        modelRowsStateFixture({
          catalogLoading: false,
          catalogError: false,
          hostUnavailableLabel: null,
          hasQuery: false,
          activeProvider: harnessEntry({
            id,
            label,
            available: false,
            requiresApiKey: true,
            unavailableReason: "missing-binary",
            error: "The resolver exhausted its candidates.",
          }),
          activeProviderState: null,
          rowsCount: 0,
          onOpenProviderSettings,
          terminalLoginSurface: null,
          runTargetHostId: null,
          onClosePicker: () => undefined,
        }),
      );

      expect(
        screen.getByRole("option", { name: `${label} CLI not found` }),
      ).toBeDefined();
      expect(screen.queryByRole("button", { name: "Add API key" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Set up CLI" }));
      expect(useProvidersFocusStore.getState().focusHarnessId).toBe(id);
      // The destination is asserted at the SEAM, not in the store. The real
      // callback (`openProviderSettings`) ends by setting the focus tab
      // itself, so a store write made here before it runs is overwritten - an
      // earlier version of this test asserted `focusTab === "general"` with
      // the callback stubbed to `vi.fn()`, and passed precisely because the
      // thing that overwrites it had been mocked away.
      expect(onOpenProviderSettings).toHaveBeenCalledTimes(1);
      expect(onOpenProviderSettings).toHaveBeenCalledWith("general");
    },
  );

  // The control for the defect the seam assertion above describes. `vi.fn()`
  // cannot catch it: the callback has to actually WRITE the focus tab, the way
  // the picker's own `openProviderSettings` does, before "the CTA reaches
  // General" means anything. Under the original code - the CTA writing
  // `setFocusTab("general")` itself and calling a no-argument callback - the
  // stand-in below is passed nothing and writes `undefined`, so this fails.
  //
  // What it does NOT prove is that the real callback honours the argument:
  // this stand-in honours it by construction. A regression inside
  // `openProviderSettings` would leave this green. That half is asserted end
  // to end in `home/__tests__/harness-model-picker.test.tsx`, which clicks Set
  // up CLI in the real picker and reads the focus store afterwards. Both
  // exist on purpose - the end-to-end test would not localise a regression,
  // and this one would not detect one in the callback.
  it("lands on General once the picker's own callback has set the tab", () => {
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: harnessEntry({
          id: "kiro",
          label: "Kiro",
          available: false,
          requiresApiKey: true,
          unavailableReason: "missing-binary",
          error: "The resolver exhausted its candidates.",
        }),
        activeProviderState: null,
        rowsCount: 0,
        // Stands in for `openProviderSettings` in `harness-model-picker.tsx`:
        // its last act is to set the focus tab, which is what made a write
        // performed before the call unobservable.
        onOpenProviderSettings: (focusTab: string) => {
          useProvidersFocusStore.getState().setFocusTab(focusTab);
        },
        terminalLoginSurface: null,
        runTargetHostId: null,
        onClosePicker: () => undefined,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Set up CLI" }));
    expect(useProvidersFocusStore.getState().focusTab).toBe("general");
  });

  it.each([
    { id: "cursor", label: "Cursor" },
    { id: "openrouter", label: "OpenRouter" },
    { id: "huggingface", label: "Hugging Face" },
  ] as const)(
    "keeps Add API key for a missing $label credential",
    ({ id, label }) => {
      const onOpenProviderSettings = vi.fn();
      render(
        modelRowsStateFixture({
          catalogLoading: false,
          catalogError: false,
          hostUnavailableLabel: null,
          hasQuery: false,
          activeProvider: harnessEntry({
            id,
            label,
            available: false,
            requiresApiKey: true,
            unavailableReason: "missing-credential",
          }),
          activeProviderState: null,
          rowsCount: 0,
          onOpenProviderSettings,
          terminalLoginSurface: null,
          runTargetHostId: null,
          onClosePicker: () => undefined,
        }),
      );

      expect(screen.queryByRole("button", { name: "Set up CLI" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Add API key" }));
      expect(useProvidersFocusStore.getState().focusHarnessId).toBe(id);
      expect(onOpenProviderSettings).toHaveBeenCalledTimes(1);
      expect(onOpenProviderSettings).toHaveBeenCalledWith("account");
    },
  );

  it.each([
    {
      reason: "external-cli-required",
      message:
        "The Amp CLI is not installed. Install it with `npx -y @ampcode/sdk install`, or point AMP_CLI_PATH at an existing amp binary.",
    },
    { reason: "other", message: "Provider registry verification failed." },
  ] as const)(
    "preserves the host remedy for $reason without a misleading CTA",
    ({ reason, message }) => {
      render(
        modelRowsStateFixture({
          catalogLoading: false,
          catalogError: false,
          hostUnavailableLabel: null,
          hasQuery: false,
          activeProvider: harnessEntry({
            id: "amp",
            label: "Amp",
            available: false,
            requiresApiKey: true,
            unavailableReason: reason,
            error: message,
          }),
          activeProviderState: null,
          rowsCount: 0,
          onOpenProviderSettings: vi.fn(),
          terminalLoginSurface: null,
          runTargetHostId: null,
          onClosePicker: () => undefined,
        }),
      );

      expect(screen.getByRole("option", { name: message })).toBeDefined();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it.each([null, undefined])(
    "keeps the legacy key CTA when the host has no reason (%s)",
    (unavailableReason) => {
      render(
        modelRowsStateFixture({
          catalogLoading: false,
          catalogError: false,
          hostUnavailableLabel: null,
          hasQuery: false,
          activeProvider: harnessEntry({
            id: "cursor",
            label: "Cursor",
            available: false,
            requiresApiKey: true,
            unavailableReason,
          }),
          activeProviderState: null,
          rowsCount: 0,
          onOpenProviderSettings: vi.fn(),
          terminalLoginSurface: null,
          runTargetHostId: null,
          onClosePicker: () => undefined,
        }),
      );
      expect(screen.getByRole("button", { name: "Add API key" })).toBeDefined();
    },
  );

  it("keeps an installed API-key-capable Droid on the terminal sign-in path when signed out", () => {
    const onOpenProviderSettings = vi.fn();
    const onClosePicker = vi.fn();
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: harnessEntry({
          id: "droid",
          label: "Droid",
          available: true,
          requiresApiKey: true,
          modelsError: catalogErrorFor(providerSignedOutMessage("droid")),
        }),
        activeProviderState: {
          ...withRunnableCandidate(terminalLoginCapableState("droid", [])),
          apiKey: { supported: true, configured: false, source: null },
          loginCapability: {
            oauthArgs: null,
            token: null,
            codePaste: null,
            terminalLogin: {},
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
        rowsCount: 0,
        onOpenProviderSettings,
        terminalLoginSurface: {
          kind: "landing",
          resolveLandingPageId: () => "draft-1",
        },
        runTargetHostId: null,
        onClosePicker,
      }),
    );

    expect(screen.queryByRole("button", { name: "Add API key" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Sign in from a terminal/ }),
    );
    expect(mocks.start).toHaveBeenCalledWith("draft-1");
    expect(onClosePicker).toHaveBeenCalledTimes(1);
    expect(onOpenProviderSettings).not.toHaveBeenCalled();
  });

  it("renders the setup CTA for a reasonix entry with the signed-out modelsError: steps + manual command, no button, no report-issue action", () => {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    const provider = harnessEntry({
      id: "reasonix",
      label: "Reasonix",
      modelsError: catalogErrorFor(providerSignedOutMessage("reasonix")),
    });
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: withRunnableCandidate(
          terminalLoginCapableState("reasonix", ["setup"]),
        ),
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: null,
        runTargetHostId: null,
        onClosePicker: () => undefined,
      }),
    );

    expect(screen.getByText("Set up Reasonix")).toBeDefined();
    expect(
      screen.getByText(
        "Reasonix keeps provider API keys in its own store, not in your shell.",
      ),
    ).toBeDefined();
    const code = screen.getByText("reasonix setup", { selector: "code" });
    expect(code).toBeDefined();
    expect(
      screen.getByText(
        "Choose “Set up in terminal” from an agent's model picker or a new task's. It opens Reasonix's setup wizard on the host that composer runs on.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        "Paste your provider API key when asked (DeepSeek by default).",
      ),
    ).toBeDefined();
    expect(screen.getByText("Refresh this list.")).toBeDefined();

    // No button of any kind - not "Open Settings" (the CTA no longer writes
    // the focus store or takes a click handler), and not "Report issue"
    // (reportIssueAvailable is true here, so its absence is the CTA's own
    // doing, not the feature being globally off).
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the host reason row and report-issue action for a reasonix entry with a DIFFERENT error message", () => {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    const provider = harnessEntry({
      id: "reasonix",
      label: "Reasonix",
      modelsError: catalogErrorFor("spawn failed: ENOENT"),
    });
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: terminalLoginCapableState("reasonix", ["setup"]),
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: null,
        runTargetHostId: null,
        onClosePicker: () => undefined,
      }),
    );

    expect(screen.queryByText("Set up Reasonix")).toBeNull();
    screen.getByRole("option", { name: "spawn failed: ENOENT" });
    expect(screen.getByRole("button", { name: "Report issue" })).toBeDefined();
  });

  it("keeps the old host reason row for a non-guidance provider (claude) even with the signed-out message", () => {
    const provider = harnessEntry({
      id: "claude",
      label: "Claude",
      modelsError: catalogErrorFor(providerSignedOutMessage("claude-code")),
    });
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        // claude-code signs in headlessly - no `providers.list` row would
        // ever declare it terminal-login capable.
        activeProviderState: null,
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: null,
        runTargetHostId: null,
        onClosePicker: () => undefined,
      }),
    );

    expect(screen.queryByText(/^Set up /)).toBeNull();
    screen.getByRole("option", {
      name: providerSignedOutMessage("claude-code"),
    });
  });

  it("renders the setup guidance (steps + manual command, no button) for reasonix even though the providers.list row has not resolved yet (activeProviderState: null) - capability-absent now preserves the override instead of hiding it", () => {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    const provider = harnessEntry({
      id: "reasonix",
      label: "Reasonix",
      modelsError: catalogErrorFor(providerSignedOutMessage("reasonix")),
    });
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: null,
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        // A landing surface IS available here, to prove the button's absence
        // comes from `canStartTerminal: false` (the host never declared the
        // capability), not merely from having nowhere to open a terminal.
        terminalLoginSurface: {
          kind: "landing",
          resolveLandingPageId: () => "draft-1",
        },
        runTargetHostId: null,
        onClosePicker: () => undefined,
      }),
    );

    expect(screen.getByText("Set up Reasonix")).toBeDefined();
    expect(
      screen.getByText(
        "Reasonix keeps provider API keys in its own store, not in your shell.",
      ),
    ).toBeDefined();
    const code = screen.getByText("reasonix setup", { selector: "code" });
    expect(code).toBeDefined();
    // "unsupported-host" placement: the post-action steps alone, never the
    // no-surface sentence naming a button this host cannot draw.
    const steps = screen.getAllByRole("listitem");
    expect(steps.map((step) => step.textContent)).toEqual([
      "Paste your provider API key when asked (DeepSeek by default).",
      "Refresh this list.",
    ]);
    expect(
      screen.queryByText(
        "Choose “Set up in terminal” from an agent's model picker or a new task's. It opens Reasonix's setup wizard on the host that composer runs on.",
      ),
    ).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("renders the terminal action and post-action steps when a landing terminalLoginSurface is provided", () => {
    const provider = harnessEntry({
      id: "reasonix",
      label: "Reasonix",
      modelsError: catalogErrorFor(providerSignedOutMessage("reasonix")),
    });
    const onClosePicker = vi.fn();
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: withRunnableCandidate(
          terminalLoginCapableState("reasonix", ["setup"]),
        ),
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: {
          kind: "landing",
          resolveLandingPageId: () => "draft-1",
        },
        runTargetHostId: null,
        onClosePicker,
      }),
    );

    const button = screen.getByRole("button", { name: /Set up in terminal/ });
    expect(button).toBeDefined();
    // With the terminal action present the step list is just the post-action
    // steps - it no longer opens with the no-surface sentence naming where the
    // button lives, since the button is right here.
    const steps = screen.getAllByRole("listitem");
    expect(steps[0]?.textContent).toContain(
      "Paste your provider API key when asked",
    );
    expect(
      screen.queryByText(
        "Choose “Set up in terminal” from an agent's model picker or a new task's. It opens Reasonix's setup wizard on the host that composer runs on.",
      ),
    ).toBeNull();

    expect(mocks.start).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onClosePicker).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it("resolves the landing page id via resolveLandingPageId() BEFORE calling start, and passes the resolved id through to it", () => {
    const provider = harnessEntry({
      id: "reasonix",
      label: "Reasonix",
      modelsError: catalogErrorFor(providerSignedOutMessage("reasonix")),
    });
    const resolveLandingPageId = vi.fn(() => "resolved-draft-7");
    const onClosePicker = vi.fn();
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: withRunnableCandidate(
          terminalLoginCapableState("reasonix", ["setup"]),
        ),
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: { kind: "landing", resolveLandingPageId },
        runTargetHostId: null,
        onClosePicker,
      }),
    );

    expect(resolveLandingPageId).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Set up in terminal/ }));

    expect(resolveLandingPageId).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    // The resolver's return - not the surface literal, not a stale id - is
    // exactly what reaches `start`, which is what the landing hook opens the
    // panel with (see `useLandingProviderStartTerminalLogin`'s own tests).
    expect(mocks.start).toHaveBeenCalledWith("resolved-draft-7");
    // And it ran BEFORE start, per `LandingSetupTerminalButton`'s ordering:
    // the draft has to be bound before the host can be asked to open a
    // terminal against it.
    const resolveOrder = resolveLandingPageId.mock.invocationCallOrder[0];
    const startOrder = mocks.start.mock.invocationCallOrder[0];
    expect(resolveOrder).toBeDefined();
    expect(startOrder).toBeDefined();
    expect(resolveOrder).toBeLessThan(startOrder);
  });

  it("with no terminalLoginSurface, renders no button and leads with the guidance's noSurfaceStep", () => {
    const provider = harnessEntry({
      id: "reasonix",
      label: "Reasonix",
      modelsError: catalogErrorFor(providerSignedOutMessage("reasonix")),
    });
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: withRunnableCandidate(
          terminalLoginCapableState("reasonix", ["setup"]),
        ),
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: null,
        runTargetHostId: null,
        onClosePicker: () => undefined,
      }),
    );

    expect(
      screen.queryByRole("button", { name: /Set up in terminal/ }),
    ).toBeNull();
    const steps = screen.getAllByRole("listitem");
    expect(steps[0]?.textContent).toBe(
      "Choose “Set up in terminal” from an agent's model picker or a new task's. It opens Reasonix's setup wizard on the host that composer runs on.",
    );
  });

  it("renders the default 'Sign in from a terminal' CTA for copilot (capability present, no guidance override)", () => {
    const provider = harnessEntry({
      id: "copilot",
      label: "Copilot",
      modelsError: catalogErrorFor(providerSignedOutMessage("copilot")),
    });
    const onClosePicker = vi.fn();
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: withRunnableCandidate(
          terminalLoginCapableState("copilot", ["login"]),
        ),
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: {
          kind: "landing",
          resolveLandingPageId: () => "draft-1",
        },
        runTargetHostId: null,
        onClosePicker,
      }),
    );

    const button = screen.getByRole("button", {
      name: /Sign in from a terminal/,
    });
    expect(button).toBeDefined();
    // Copilot has no manual-command override - `manualCommand: null` - so the
    // "Installed the CLI yourself?" line must not render for it.
    expect(screen.queryByText(/Installed the CLI yourself\?/)).toBeNull();

    expect(mocks.start).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(onClosePicker).toHaveBeenCalledTimes(1);
    expect(mocks.start).toHaveBeenCalledTimes(1);
  });

  it("hides the copilot CTA on a host that cannot carry the landing scope, leaving no always-failing button", () => {
    setScopeSupport("unsupported");
    const provider = harnessEntry({
      id: "copilot",
      label: "Copilot",
      modelsError: catalogErrorFor(providerSignedOutMessage("copilot")),
    });
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: terminalLoginCapableState("copilot", ["login"]),
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: {
          kind: "landing",
          resolveLandingPageId: () => "draft-1",
        },
        runTargetHostId: null,
        onClosePicker: vi.fn(),
      }),
    );

    // Identical props to the CTA test above; only the host's negotiated
    // `providers.startTerminalLogin` major differs. Copilot is the sharpest
    // case: on the generic guidance its `manualCommand` is null, so a button
    // that always fails would be the user's ONLY affordance.
    expect(
      screen.queryByRole("button", { name: /Sign in from a terminal/ }),
    ).toBeNull();
    // The guidance itself stays - it is what is left to act on.
    expect(screen.getByText(/Set up Copilot/)).toBeDefined();
  });

  it("shows the pack's preparing state instead of the copilot CTA while the provider cannot spawn", () => {
    const provider = harnessEntry({
      id: "copilot",
      label: "Copilot",
      modelsError: catalogErrorFor(providerSignedOutMessage("copilot")),
    });
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: {
          ...terminalLoginCapableState("copilot", ["login"]),
          managedInstallState: { status: "downloading", percent: 55 },
        },
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: {
          kind: "landing",
          resolveLandingPageId: () => "draft-1",
        },
        runTargetHostId: null,
        onClosePicker: vi.fn(),
      }),
    );

    // The button would close the picker and send a request whose only answer
    // is the host's `preparing` error; the wait is what to show instead.
    expect(
      screen.queryByRole("button", { name: /Sign in from a terminal/ }),
    ).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Preparing Copilot… 55%",
    );
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("renders the plain host reason row, not the setup CTA, for copilot with capability absent (no guidance override to fall back on)", () => {
    const provider = harnessEntry({
      id: "copilot",
      label: "Copilot",
      modelsError: catalogErrorFor(providerSignedOutMessage("copilot")),
    });
    render(
      modelRowsStateFixture({
        catalogLoading: false,
        catalogError: false,
        hostUnavailableLabel: null,
        hasQuery: false,
        activeProvider: provider,
        activeProviderState: null,
        rowsCount: 0,
        onOpenProviderSettings: () => undefined,
        terminalLoginSurface: {
          kind: "landing",
          resolveLandingPageId: () => "draft-1",
        },
        runTargetHostId: null,
        onClosePicker: () => undefined,
      }),
    );

    expect(screen.queryByText(/^Set up /)).toBeNull();
    screen.getByRole("option", { name: providerSignedOutMessage("copilot") });
  });
});
