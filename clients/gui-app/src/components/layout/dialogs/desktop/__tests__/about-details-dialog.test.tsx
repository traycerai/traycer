import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopSupportBridge } from "@/lib/windows/types";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { AboutDetailsDialog } from "@/components/layout/dialogs/desktop/about-details-dialog";
import { createDesktopSupportBridgeStub } from "./support-bridge-stub";
import type { ReactNode } from "react";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

/**
 * Every link surface below reaches the external-link bridge mutation, which
 * needs a `QueryClientProvider` above it.
 */
function render(ui: ReactNode): RenderResult {
  return renderUi(ui, { wrapper: WithTestQueryClient });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useDesktopDialogStore.setState({
    activeDialog: null,
    reportIssueAvailable: false,
    reportIssueContext: null,
    reportIssueDraftId: 0,
  });
});

function unavailableSupport(): DesktopSupportBridge {
  return {
    ...createDesktopSupportBridgeStub(),
    getSnapshot: () =>
      Promise.reject(new Error("secret-token-should-never-render")),
  };
}

function readySupport(): DesktopSupportBridge {
  return {
    ...createDesktopSupportBridgeStub(),
    getSnapshot: () =>
      Promise.resolve({
        appName: "Traycer",
        appVersion: "1.1.8",
        supportEmail: "support@traycer.ai",
        privateDeliveryAvailable: true,
        platform: "darwin",
        arch: "arm64",
        versions: {
          electron: "42.7.1",
          chrome: "148.0.7778.280",
          node: "24.18.0",
        },
        host: {
          status: "ready" as const,
          version: "1.1.8",
          pid: 12257,
          hostId: "host-1",
        },
        logs: [],
        user: {
          status: "signed-in",
          userName: "Avery Morgan",
          email: "avery.morgan@example.test",
        },
        links: [],
      }),
  };
}

describe("<AboutDetailsDialog />", () => {
  it("shows the support address as a detail row", async () => {
    render(
      <AboutDetailsDialog
        open
        onOpenChange={() => {}}
        support={readySupport()}
      />,
    );

    expect((await screen.findByText("Support")).nextSibling?.textContent).toBe(
      "support@traycer.ai",
    );
  });

  it("copies every detail row as label/value lines", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

    render(
      <AboutDetailsDialog
        open
        onOpenChange={() => {}}
        support={readySupport()}
      />,
    );

    const copyButton = await screen.findByRole("button", {
      name: "Copy details",
    });
    // Awaited inside `act` rather than followed by a `findByRole`: the copied
    // label reverts on a real 1500ms timer (`useClipboardCopy`'s `resetMs`),
    // and a polling query racing that timer is a flake on a loaded runner -
    // it failed exactly once, in a combined run, and passed alone. Flushing
    // the clipboard promise and React's commit here settles the button's name
    // before the timer is even queued, so the assertion below is synchronous
    // and has no window to lose.
    await act(async () => {
      fireEvent.click(copyButton);
      // The clipboard write is already resolved, so one turn of the microtask
      // queue is all `setCopied(true)` is waiting on; `act` commits it before
      // returning.
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledWith(
      [
        "App version: 1.1.8",
        "Signed in: Avery Morgan <avery.morgan@example.test>",
        "Support: support@traycer.ai",
        "Platform: darwin arm64",
        "Electron: 42.7.1",
        "Chrome: 148.0.7778.280",
        "Node: 24.18.0",
        "Host version: 1.1.8 (pid 12257)",
      ].join("\n"),
    );
    screen.getByRole("button", { name: "Copied details" });
  });

  it("labels the app and host versions separately in the details grid", async () => {
    render(
      <AboutDetailsDialog
        open
        onOpenChange={() => {}}
        support={readySupport()}
      />,
    );

    await screen.findByText("App version");
    screen.getByText("Host version");
    expect(screen.queryByText("Version")).toBeNull();
    expect(screen.queryByText("Host")).toBeNull();
  });

  it("hides the copy action while details are unavailable", async () => {
    render(
      <AboutDetailsDialog
        open
        onOpenChange={() => {}}
        support={unavailableSupport()}
      />,
    );

    await waitFor(() => {
      screen.getByText("Could not load desktop details.");
    });
    expect(screen.queryByRole("button", { name: "Copy details" })).toBeNull();
  });

  it("gates the failed-snapshot report action on capability and never forwards the raw error", async () => {
    render(
      <AboutDetailsDialog
        open
        onOpenChange={() => {}}
        support={unavailableSupport()}
      />,
    );

    await waitFor(() => {
      screen.getByText("Could not load desktop details.");
    });
    expect(screen.queryByText(/secret-token-should-never-render/)).toBeNull();
    // Capability-gated off by default.
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    // Awaited rather than read synchronously: the `unavailable` commit happens
    // outside `act` (the snapshot promise rejects while `waitFor` polls), so
    // the `ReportIssueAction`'s store subscription is a passive effect React
    // may not have flushed yet. A store write before that lands notifies no one
    // and the button only appears on the effect's catch-up render, which a
    // slow runner can put after a synchronous `getByRole`.
    fireEvent.click(
      await screen.findByRole("button", { name: "Report issue" }),
    );
    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Couldn't load desktop details",
        message: null,
        code: null,
        source: "About Traycer",
      },
    });
  });

  it("gates the missing-support-bridge report action on capability", () => {
    render(<AboutDetailsDialog open onOpenChange={() => {}} support={null} />);

    screen.getByText(
      "Traycer couldn’t reach desktop diagnostics. Reopen this window and try again.",
    );
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState().reportIssueContext).toMatchObject({
      title: "Couldn't load desktop details",
      message: null,
      code: null,
      source: "About Traycer",
    });
  });
});
