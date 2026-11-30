import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostDoorState } from "@traycer-clients/shared/host-transport/host-door-state";
import type { SelectionKernelSnapshot } from "@traycer-clients/shared/host-selection/selection-evidence-kernel";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowHostModalHost } from "@/components/layout/dialogs/window-host-modal-host";
import {
  HostReadinessControllerContext,
  type DefaultHostReadinessPresentation,
  type HostReadinessController,
  type SurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { noteHostDoorState, useHostDoorStateStore } from "@/stores/host/host-door-state-store";
import {
  EMPTY_COMPOSER_DRAFT,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { setMobileApp } from "@/lib/mobile-app";

const signOut = vi.hoisted(() => vi.fn<() => Promise<boolean>>(() => Promise.resolve(false)));

vi.mock("@/lib/host/runtime", async (load) => {
  const actual = await load<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostBinding: () => ({ auth: { signOut } }),
    useAuthService: () => ({ signOut }),
  };
});

const HOST_ID = "computer-a";
const DRAFT_CHAT_ID = "chat-under-host-cover";
const DRAFT_CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "unsent composer draft" }] },
  ],
};

const PRESENTATION: DefaultHostReadinessPresentation = {
  targetKind: "unknown",
  localBootIntent: false,
  localHostState: "unknown",
  stage: "loading",
  progress: null,
  lastProgress: null,
  provisioningError: null,
  ensureFailure: null,
  provisioning: false,
  removed: false,
  hostBusy: false,
  canManageHost: false,
  retryProvisioning: () => undefined,
  forceProvisioning: () => undefined,
  reinstall: () => undefined,
  configureShell: () => undefined,
  refreshDirectory: () => undefined,
  openSettings: () => undefined,
  compatibility: {
    status: "compatible",
    degraded: false,
    unreachable: false,
    hostStatus: null,
  },
};

const READINESS: SurfaceReadiness = { kind: "ready" };

const CONTROLLER: HostReadinessController = {
  readinessFor: () => READINESS,
  defaultHostPresentation: PRESENTATION,
  hasBeenDefaultHostReady: false,
};

function applySnapshot(overrides: Partial<SelectionKernelSnapshot>): void {
  const snapshot: SelectionKernelSnapshot = {
    attached: true,
    preferredHostId: null,
    targetHostId: HOST_ID,
    effectiveHostId: null,
    leases: [],
    selectionRevision: 1,
    ...overrides,
  };
  useSelectionAuthorityStore.getState().applyKernelSnapshot(snapshot);
}

function refused(kind: HostDoorState["kind"], detail: HostDoorState["detail"]): void {
  noteHostDoorState({ hostId: HOST_ID, kind, detail });
}

function renderNarrator(): void {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostReadinessControllerContext.Provider value={CONTROLLER}>
          <WindowHostModalHost bypassed={false} />
        </HostReadinessControllerContext.Provider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

function buttonLabels(): string[] {
  return screen.getAllByRole("button").map((button) => button.textContent?.trim() ?? "");
}

function expectComposerDraftSaved(): void {
  expect(useComposerDraftStore.getState().drafts[DRAFT_CHAT_ID]?.content).toEqual(
    DRAFT_CONTENT,
  );
}

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  useDesktopDialogStore.getState().setReportIssueAvailable(true);
  useHostDoorStateStore.setState({ byHost: new Map() });
  useComposerDraftStore.setState({
    drafts: {
      [DRAFT_CHAT_ID]: { ...EMPTY_COMPOSER_DRAFT, content: DRAFT_CONTENT },
    },
    pendingSubmittedDraftDeletes: {},
  });
  applySnapshot({});
  setMobileApp(false);
});

afterEach(() => {
  cleanup();
  useSelectionAuthorityStore.getState().reset();
  useHostDoorStateStore.setState({ byHost: new Map() });
  useComposerDraftStore.setState({ drafts: {}, pendingSubmittedDraftDeletes: {} });
  useDesktopDialogStore.getState().setReportIssueAvailable(false);
  useAuthStore.setState({ status: "signed-out" });
  setMobileApp(false);
});

describe("<WindowHostModalHost /> T12 Group 6 copy", () => {
  it("shows C1's No reason known words and offers only Open settings", () => {
    refused("not-admitted", null);
    renderNarrator();

    expect(screen.getByTestId("window-host-modal-title").textContent).toBe(
      "This account cannot access this computer",
    );
    expect(screen.getByTestId("window-host-modal-description").textContent).toBe(
      "Switch accounts to use it.",
    );
    expect(buttonLabels()).toEqual(["Open settings"]);
    expect(screen.queryByRole("button", { name: /report issue/i })).toBeNull();
    expectComposerDraftSaved();
  });

  it("keeps C1's No reason known cover up when the computer is already serving", () => {
    const servingLease: HostLeaseSnapshot = {
      hostId: HOST_ID,
      status: "ready",
      dead: null,
    };
    applySnapshot({
      targetHostId: HOST_ID,
      effectiveHostId: HOST_ID,
      leases: [servingLease],
    });
    refused("not-admitted", null);
    renderNarrator();

    expect(
      screen.getByTestId("window-host-modal").getAttribute("data-variant"),
    ).toBe("not-admitted");
    expectComposerDraftSaved();
  });

  it.each([
    ["token-unavailable", "We can't confirm access to this computer right now", "We'll try again. Your draft is saved.", ["Open settings"]],
    ["keys-unavailable", "This computer needs to connect once before it can verify access", "Check its connection, then retry.", ["Retry", "Open settings"]],
    ["clock-skew", "This computer's date or time appears incorrect", "Enable automatic date and time on that computer, then retry.", ["Retry", "Open settings"]],
    ["token-expired", "Access needs to be renewed before you can reconnect", "Connect to the internet and retry. Work already started remains on this computer.", ["Retry", "Open settings"]],
    ["enrolment-broken", "This computer's connection to the team needs repair", "Ask a team administrator to restore it. Work is still stored here.", ["Open settings"]],
    ["membership-removed", "You no longer have access to this team's computer", "Ask a team administrator if this is unexpected. Work you started continues for the team.", ["Open settings"]],
    ["not-a-member", "This computer belongs to a team", "This account is not a member. Switch accounts to use Traycer here.", ["Switch account", "Open settings"]],
  ] as const)("renders C1's exact %s cover", (kind, title, description, actions) => {
    refused(kind, { code: kind, doorReason: kind.replaceAll("-", "_") });
    renderNarrator();

    expect(screen.getByTestId("window-host-modal-title").textContent).toBe(title);
    expect(screen.getByTestId("window-host-modal-description").textContent).toBe(description);
    expect(buttonLabels()).toEqual(actions);
    expectComposerDraftSaved();
  });

  it("keeps an unknown reason on the existing offline cover and adds its code once", () => {
    refused("unrecognised-refusal", {
      code: "future_reason_code",
      doorReason: "future_reason_code",
    });
    renderNarrator();

    expect(screen.getByTestId("window-host-modal-title").textContent).toBe(
      "No host is available",
    );
    expect(screen.getByTestId("window-host-modal-description").textContent).toBe(
      "Traycer can't reach any of this account's hosts right now. It will connect again on its own as soon as one comes back.",
    );
    expect(screen.getByText("Reason: future_reason_code")).toBeTruthy();
    expect(screen.getAllByText("Reason: future_reason_code")).toHaveLength(1);
    expect(buttonLabels()).toEqual(["Retry", "Open settings", "Report issue"]);
    expectComposerDraftSaved();
  });

  it("does not cover the app while access checks are delayed", () => {
    refused("access-check-delayed", null);
    renderNarrator();

    expect(screen.queryByTestId("window-host-modal")).toBeNull();
    expect(screen.queryByTestId("window-host-startup-card")).toBeNull();
    expectComposerDraftSaved();
  });
});
