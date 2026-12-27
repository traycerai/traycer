import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AppErrorScreen } from "@/components/errors/app-error-screen";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { WindowReloadProvider } from "@/components/layout/bridges/window-reload-provider";
import { buildDirtyHandle } from "@/components/layout/bridges/__tests__/window-reload-test-support";

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useDesktopDialogStore.setState({
    activeDialog: null,
    reportIssueAvailable: false,
    reportIssueContext: null,
    reportIssueDraftContext: null,
  });
});

describe("<AppErrorScreen />", () => {
  it("renders the recovery card with both actions and the error detail", () => {
    const onRefresh = vi.fn();
    const onReturnToStart = vi.fn();
    render(
      <AppErrorScreen
        error={new Error("Cannot subscribe with a closed WsStreamClient.")}
        capture={null}
        onRefresh={onRefresh}
        onReturnToStart={onReturnToStart}
      />,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Something went wrong")).toBeTruthy();
    expect(
      screen.getByText("Cannot subscribe with a closed WsStreamClient."),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /refresh window/i }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(onReturnToStart).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );
    expect(onReturnToStart).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("uses the shared reload guard on Refresh and preserves dirty work when kept open", async () => {
    __getOpenEpicRegistryForTests().acquire("epic-error-refresh", () =>
      buildDirtyHandle("epic-error-refresh"),
    );
    const onRefresh = vi.fn();
    render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <WindowReloadProvider>
          <AppErrorScreen
            error={new Error("render failed")}
            capture={null}
            onRefresh={onRefresh}
            onReturnToStart={() => undefined}
          />
        </WindowReloadProvider>
      </RunnerHostProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /refresh window/i }));

    expect(
      await screen.findByText("You have unsynced changes."),
    ).not.toBeNull();
    expect(
      screen.getByText("They'll be discarded if you reload this window now."),
    ).not.toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Keep open" }));

    expect(onRefresh).not.toHaveBeenCalled();
    expect(__getOpenEpicRegistryForTests().getUnsyncedEdits()).not.toHaveLength(
      0,
    );
  });

  it("calls AppErrorScreen Refresh after confirming the dirty-window prompt", async () => {
    __getOpenEpicRegistryForTests().acquire("epic-error-refresh", () =>
      buildDirtyHandle("epic-error-refresh"),
    );
    const onRefresh = vi.fn();
    render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <WindowReloadProvider>
          <AppErrorScreen
            error={new Error("render failed")}
            capture={null}
            onRefresh={onRefresh}
            onReturnToStart={() => undefined}
          />
        </WindowReloadProvider>
      </RunnerHostProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /refresh window/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload anyway" }),
    );

    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("omits the detail line when the error carries no message", () => {
    render(
      <AppErrorScreen
        error={null}
        capture={null}
        onRefresh={() => undefined}
        onReturnToStart={() => undefined}
      />,
    );

    expect(screen.getByText("Something went wrong")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /refresh window/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /return to start page/i }),
    ).toBeTruthy();
  });

  it("truncates an overly long error message", () => {
    render(
      <AppErrorScreen
        error={new Error("x".repeat(500))}
        capture={null}
        onRefresh={() => undefined}
        onReturnToStart={() => undefined}
      />,
    );

    const detail = screen.getByText(/x{100,}/);
    const text = String(detail.textContent);
    expect(text.endsWith("…")).toBe(true);
    expect(text.length).toBeLessThanOrEqual(301);
  });

  it("still builds a private cause for a blank-message error (gated on the catch, not on a displayable message)", () => {
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    const error = new Error("");
    const capture = captureReportIssueError({
      error,
      componentStack: "in Foo",
      errorCode: null,
      sourceAction: "App crash",
    });

    render(
      <AppErrorScreen
        error={error}
        capture={capture}
        onRefresh={() => undefined}
        onReturnToStart={() => undefined}
      />,
    );

    // The public detail line is correctly absent - there is nothing safe and
    // displayable to show - but the private cause must still exist.
    fireEvent.click(screen.getByRole("button", { name: /report issue/i }));
    const draft = useDesktopDialogStore.getState().reportIssueDraftContext;
    expect(draft?.privateDiagnostics.cause).not.toBeNull();
    expect(draft?.privateDiagnostics.cause?.componentStack).toBe("in Foo");
    expect(draft?.privateDiagnostics.cause?.type).toBe("Error");
    expect(draft?.privateDiagnostics.fingerprint).toMatch(/^fp:v1:/);
  });
});
