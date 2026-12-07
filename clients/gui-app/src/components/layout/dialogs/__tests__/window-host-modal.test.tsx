const appVersion = vi.hoisted((): { current: string | null } => ({
  current: null,
}));
vi.mock("@/lib/app-version", () => ({
  getClientAppVersion: () => appVersion.current,
  getClientAppVersionLabel: () => "v0.0.0",
}));

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

const olderHostUpdate = vi.hoisted(() => ({
  update: vi.fn(),
  pending: false,
  writable: true,
  remotePending: false,
  failure: null as {
    readonly message: string;
    readonly code: string | null;
  } | null,
}));
vi.mock("@/hooks/host/use-older-host-update", () => ({
  useOlderHostUpdate: () => olderHostUpdate,
}));
vi.mock("@/hooks/host/use-host-provisioning-progress", () => ({
  useHostProvisioningProgress: () => null,
}));

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { SelectionIncompatibility } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { ClientCompatibilityRequirement } from "@traycer/protocol/framework/index";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  WindowHostModal,
  type WindowHostModalProps,
} from "@/components/layout/dialogs/window-host-modal";
import type { HostProgressView } from "@/lib/host/host-progress-copy";
import type { ReactNode } from "react";
import {
  FocusTestEditor,
  FocusTestSurface,
} from "@/components/chat/composer/__tests__/composer-focus-test-support";
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import { setMobileApp } from "@/lib/mobile-app";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { olderHostUpdateVariant } from "@/lib/host/window-narration";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetPrimaryFocusCoordinatorForTests();
  setMobileApp(false);
  useDesktopDialogStore.setState({ reportIssueAvailable: false });
});

beforeEach(() => {
  appVersion.current = null;
  olderHostUpdate.update = vi.fn();
  olderHostUpdate.pending = false;
  olderHostUpdate.writable = true;
  olderHostUpdate.remotePending = false;
  olderHostUpdate.failure = null;
});

function buildProgress(overrides: Partial<HostProgressView>): HostProgressView {
  return {
    heading: "Setting up Traycer Host…",
    shortLabel: "Setting up…",
    detail: null,
    stage: null,
    percent: null,
    transferLabel: null,
    ...overrides,
  };
}

function baseProps(
  overrides: Partial<WindowHostModalProps>,
): WindowHostModalProps {
  return {
    cause: "no-usable-host",
    variant: { kind: "offline" },
    progress: null,
    bootBody: null,
    onRetry: null,
    retryPending: false,
    onOpenSettings: () => undefined,
    // The DIALOG ignores this - it keeps its own right-aligned footer - and
    // this base describes a settled ∅, which is never settings-only anyway.
    settingsOnly: false,
    // The default mirrors this base's `cause: "no-usable-host"` - a settled
    // failure - so existing fixtures keep describing the state they were
    // written for. The healthy-start arm passes these explicitly.
    showReportIssue: true,
    settingsEmphasis: "button",
    ...overrides,
  };
}

function renderModal(props: WindowHostModalProps) {
  return render(<WindowHostModal {...props} />);
}

function renderModalWithProviders(props: WindowHostModalProps) {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <WindowHostModal {...props} />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

describe("<WindowHostModal />", () => {
  it("draws different titles for offline + cold-start vs offline + no-usable-host", () => {
    renderModal(
      baseProps({ cause: "cold-start", variant: { kind: "offline" } }),
    );
    const coldStartTitle = screen.getByTestId(
      "window-host-modal-title",
    ).textContent;

    cleanup();

    renderModal(
      baseProps({ cause: "no-usable-host", variant: { kind: "offline" } }),
    );
    const noUsableHostTitle = screen.getByTestId(
      "window-host-modal-title",
    ).textContent;

    expect(coldStartTitle).not.toBe(noUsableHostTitle);
  });

  it("sets data-variant and data-cause on the content", () => {
    renderModal(
      baseProps({ cause: "cold-start", variant: { kind: "offline" } }),
    );
    const content = screen.getByTestId("window-host-modal");
    expect(content.getAttribute("data-variant")).toBe("offline");
    expect(content.getAttribute("data-cause")).toBe("cold-start");
  });

  it("update-host: shows hostVersion, minSupportedVersion, and code in the incompatible detail", () => {
    const detail: SelectionIncompatibility = {
      code: "protocol-major-behind",
      hostVersion: "1.0.0",
      minSupportedVersion: "1.2.0",
      clientCompatibility: null,
    };
    renderModal(
      baseProps({
        variant: {
          kind: "update-host",
          hostId: "host-a",
          isTargetHost: true,
          detail,
        },
      }),
    );
    const body = screen.getByTestId("window-host-modal-incompatible-detail");
    expect(body.textContent).toContain("1.0.0");
    expect(body.textContent).toContain("1.2.0");
    expect(body.textContent).toContain("protocol-major-behind");
  });

  it("update-host: Update now is present for a host behind this app and runs the update hook", () => {
    appVersion.current = "1.5.0";
    const detail: SelectionIncompatibility = {
      code: "protocol-major-behind",
      hostVersion: "1.0.0",
      minSupportedVersion: "1.2.0",
      clientCompatibility: null,
    };
    renderModal(
      baseProps({
        variant: {
          kind: "update-host",
          hostId: "host-a",
          isTargetHost: true,
          detail,
        },
      }),
    );
    const button = screen.getByTestId("window-host-modal-update-host");
    expect(button.textContent).toBe("Update now");
    fireEvent.click(button);
    expect(olderHostUpdate.update).toHaveBeenCalledTimes(1);
  });

  it("update-host: a remote host gets the remote description", () => {
    const detail: SelectionIncompatibility = {
      code: "protocol-major-behind",
      hostVersion: "1.0.0",
      minSupportedVersion: "1.2.0",
      clientCompatibility: null,
    };
    renderModal(
      baseProps({
        variant: {
          kind: "update-host",
          hostId: "host-b",
          isTargetHost: false,
          detail,
        },
      }),
    );
    const description = screen.getByTestId("window-host-modal-description");
    expect(description.textContent).toBe(
      "That computer's Traycer Host is running a version this app can't talk to. Update it to continue - its agents and history are untouched.",
    );
  });

  it("update-host: Update now is absent when this app is the outdated leg", () => {
    appVersion.current = "1.0.0";
    const detail: SelectionIncompatibility = {
      code: "protocol-major-behind",
      hostVersion: "9.9.9",
      minSupportedVersion: "1.2.0",
      clientCompatibility: null,
    };
    renderModal(
      baseProps({
        variant: {
          kind: "update-host",
          hostId: "host-a",
          isTargetHost: true,
          detail,
        },
      }),
    );
    expect(screen.queryByTestId("window-host-modal-update-host")).toBeNull();
  });

  it("older-host cover: an unknown host version is Host update needed, with Update now and no host-version line", () => {
    appVersion.current = "1.0.0";
    renderModal(
      baseProps({
        variant: olderHostUpdateVariant("host-a", true, null),
      }),
    );

    expect(screen.getByTestId("window-host-modal-title").textContent).toBe(
      "Host update needed",
    );
    expect(
      screen.getByTestId("window-host-modal-update-host").textContent,
    ).toBe("Update now");
    const detail = screen.getByTestId("window-host-modal-incompatible-detail");
    expect(detail.textContent).toContain("Reason: older-host");
    expect(detail.textContent).toContain("Minimum supported: 2.0.0");
    expect(detail.textContent).not.toContain("Host version:");
  });

  it("older-host cover: a newer host version still offers Update now", () => {
    appVersion.current = "1.0.0";
    renderModal(
      baseProps({
        variant: olderHostUpdateVariant("host-a", true, "9.9.9"),
      }),
    );

    expect(screen.getByTestId("window-host-modal-title").textContent).toBe(
      "Host update needed",
    );
    expect(
      screen.getByTestId("window-host-modal-update-host").textContent,
    ).toBe("Update now");
    expect(screen.queryByText("Your app is too old")).toBeNull();
  });

  it("older-host cover: a remote pending update replaces Update now", () => {
    olderHostUpdate.remotePending = true;
    const props = baseProps({
      variant: olderHostUpdateVariant("host-a", true, "1.5.4"),
    });
    renderModal(props);

    expect(screen.queryByTestId("window-host-modal-update-host")).toBeNull();
    expect(screen.getByText("Update pending")).toBeTruthy();
    expect(
      screen.getByText(
        "Applied on this host's next check-in — within ~10 minutes, and only when no sessions are running.",
      ),
    ).toBeTruthy();

    olderHostUpdate.remotePending = false;
    cleanup();
    renderModal(props);

    expect(
      screen.getByTestId("window-host-modal-update-host").textContent,
    ).toBe("Update now");
    expect(screen.queryByText("Update pending")).toBeNull();
  });

  it("renders heading and percent - never the byte count or the lane's message - in window-host-modal-progress when progress is set and bootBody is null", () => {
    renderModal(
      baseProps({
        variant: { kind: "offline" },
        progress: buildProgress({
          heading: "Setting up Traycer Host…",
          percent: 42,
          transferLabel: "1.0 MB of 2.0 MB",
          detail: "extracting host archive into /Users/me/.traycer/staging",
        }),
        bootBody: null,
      }),
    );
    const progressBlock = screen.getByTestId("window-host-modal-progress");
    expect(progressBlock.textContent).toContain("Setting up Traycer Host…");
    expect(progressBlock.textContent).toContain("42%");
    // The view carries both (supplied above); the launch card draws neither -
    // same rule as the boot body's bar, see `HostProgress`.
    expect(progressBlock.textContent).not.toContain("MB");
    expect(progressBlock.textContent).not.toContain("extracting host archive");
  });

  it("the bootstrap body wins over progress when both are supplied", () => {
    renderModal(
      baseProps({
        variant: { kind: "offline" },
        progress: buildProgress({}),
        bootBody: <div data-testid="local-bootstrap-body">boot</div>,
      }),
    );
    expect(screen.getByTestId("local-bootstrap-body")).toBeTruthy();
    expect(screen.queryByTestId("window-host-modal-progress")).toBeNull();
  });

  it("does not close on Escape or an outside pointer-down — there is no dismissal path", () => {
    renderModal(baseProps({ variant: { kind: "offline" } }));
    expect(screen.getByTestId("window-host-modal")).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("window-host-modal")).toBeTruthy();

    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(screen.getByTestId("window-host-modal")).toBeTruthy();
  });
});

describe("<WindowHostModal /> update-client (epoch rejection)", () => {
  // Typed at the CONTRACT rather than inferred: a `typeof requirement`
  // override type narrows every member to the literal this fixture happens to
  // use, so the "host could not read a version" case below - the whole point
  // of the second arm - would not type-check.
  const requirement: ClientCompatibilityRequirement = {
    minimumCompatibilityEpoch: 2,
    observedCompatibilityEpoch: 1,
    failure: "below-minimum",
    observedClientKind: "desktop",
    observedClientAppVersion: "1.1.10",
    observedClientAppVersionStatus: "valid",
    // oxlint-disable-next-line typescript/no-deprecated -- Required null placeholder retained for shipped-client wire compatibility.
    minimumKnownClientAppVersion: null,
    // oxlint-disable-next-line typescript/no-deprecated -- Required null placeholder retained for shipped-client wire compatibility.
    upgradeChannel: null,
    hostReleaseChannel: "rc",
  };

  function updateClientProps(
    overrides: Partial<ClientCompatibilityRequirement>,
  ): WindowHostModalProps {
    return baseProps({
      variant: {
        kind: "update-client",
        hostId: "host-a",
        isTargetHost: true,
        requirement: { ...requirement, ...overrides },
      },
    });
  }

  it("titles the app update and names the observed version plus the generic remedy", () => {
    renderModalWithProviders(updateClientProps({}));
    expect(screen.getByTestId("window-host-modal-title").textContent).toBe(
      "Update Traycer to continue",
    );
    const description = screen.getByTestId(
      "window-host-modal-description",
    ).textContent;
    expect(description).toContain("1.1.10");
    expect(description).toContain("the latest version");
    expect(description).not.toContain("1.2.0-rc.2");
  });

  it("says so plainly when the host could not read a version", () => {
    renderModalWithProviders(
      updateClientProps({
        observedClientAppVersion: null,
        observedClientAppVersionStatus: "invalid",
      }),
    );
    expect(
      screen.getByTestId("window-host-modal-description").textContent,
    ).toBe(
      "This Traycer installation is too old to identify a compatible generation. Install the latest Traycer app.",
    );
  });

  it("offers an app-update action and NEVER an Update host button", () => {
    renderModalWithProviders(updateClientProps({}));
    // The host is the newer leg by construction here, so re-installing it can
    // only fail while implying the user is fixing the right machine.
    expect(screen.queryByTestId("window-host-modal-update-host")).toBeNull();
    expect(screen.queryByTestId("window-host-modal-retry")).toBeNull();
    // No update bridge in this shell, so the remedy is the first-party
    // download page - the arm that guarantees this surface is never a dead end.
    expect(
      screen.getByTestId("client-update-required-download-page"),
    ).toBeTruthy();
  });

  it("keeps Report issue available as a secondary action", () => {
    // The shell decides whether reporting exists at all; this arm's job is to
    // ASK for it (`showReportIssue`), which is invisible unless the store says
    // the affordance is available.
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    renderModalWithProviders(updateClientProps({}));
    expect(screen.getByRole("button", { name: /report issue/i })).toBeTruthy();
  });

  it("puts the epoch numbers in the detail block, not the headline", () => {
    renderModalWithProviders(updateClientProps({}));
    const detail = screen.getByTestId(
      "window-host-modal-client-compatibility-detail",
    ).textContent;
    // Users act on an application update, not on an internal protocol
    // generation - so the numbers belong where support reads them.
    expect(detail).toContain("host needs 2");
    expect(detail).toContain("this app declares 1");
    expect(
      screen.getByTestId("window-host-modal-title").textContent,
    ).not.toContain("generation 2");
  });
});

describe("<WindowHostModal /> closing", () => {
  it("gives focus back to the field being typed in when its parent stops rendering it", async () => {
    // The verdict blinks at launch over a composer that already holds focus;
    // this modal has no trigger, so Radix would leave focus on the body.
    const props = baseProps({});
    function Parent(parentProps: { readonly shown: boolean }) {
      return (
        <>
          <input aria-label="Composer" />
          {parentProps.shown ? <WindowHostModal {...props} /> : null}
        </>
      );
    }
    const view = render(<Parent shown={false} />);
    const field = screen.getByRole("textbox", { name: "Composer" });
    field.focus();

    view.rerender(<Parent shown />);
    const modal = await screen.findByTestId("window-host-modal");
    expect(modal.contains(document.activeElement)).toBe(true);

    vi.useFakeTimers();
    view.rerender(<Parent shown={false} />);
    await act(async () => {
      await vi.runAllTimersAsync();
    });

    expect(screen.queryByTestId("window-host-modal")).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  // The Start Page composer mounts while the modal already hides it, so its
  // mount autofocus is refused and nothing asks again; the modal recorded the
  // body and the Start Page has no pane to return to.
  function StartPage(props: {
    readonly composer: boolean;
    readonly modal: boolean;
  }): ReactNode {
    return (
      <PrimaryFocusCoordinatorProvider>
        {props.composer ? (
          <FocusTestSurface focused activate={() => undefined}>
            <FocusTestEditor label="composer" isActive />
          </FocusTestSurface>
        ) : null}
        {props.modal ? <WindowHostModal {...baseProps({})} /> : null}
      </PrimaryFocusCoordinatorProvider>
    );
  }

  async function closeModalUnderComposer(): Promise<HTMLElement> {
    const view = render(<StartPage composer={false} modal />);
    await screen.findByTestId("window-host-modal");
    view.rerender(<StartPage composer modal />);
    const editor = await screen.findByRole("textbox", { hidden: true });
    vi.useFakeTimers();
    view.rerender(<StartPage composer modal={false} />);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(screen.queryByTestId("window-host-modal")).toBeNull();
    return editor;
  }

  it("focuses the Start Page composer that mounted under the modal once its parent stops rendering it", async () => {
    const editor = await closeModalUnderComposer();
    expect(document.activeElement).toBe(editor);
  });

  it("leaves focus off the composer on the installed mobile app", async () => {
    setMobileApp(true);
    await closeModalUnderComposer();
    expect(document.activeElement).toBe(document.body);
  });
});
