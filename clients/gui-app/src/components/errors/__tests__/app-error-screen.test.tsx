import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { AppErrorScreen } from "@/components/errors/app-error-screen";
import { WebViewLoadError } from "@/lib/deferred-component";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";
import { setWebApp } from "@/lib/mobile-app";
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

describe("<AppErrorScreen /> on the website", () => {
  const originalLocation = Object.getOwnPropertyDescriptor(window, "location");

  afterEach(() => {
    setWebApp(false);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    if (originalLocation !== undefined) {
      Object.defineProperty(window, "location", originalLocation);
    }
  });

  function renderScreen(onRefresh: () => void, error: Error): void {
    render(
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <WindowReloadProvider>
          <AppErrorScreen
            error={error}
            capture={null}
            onRefresh={onRefresh}
            onReturnToStart={() => undefined}
          />
        </WindowReloadProvider>
      </RunnerHostProvider>,
    );
  }

  /**
   * Renders the screen against one answer of `/app-version.json` and returns
   * once that answer, and what it holds, has been read.
   */
  async function renderAnswered(
    answer: Promise<Response>,
    onRefresh: () => void,
    error: Error,
  ): Promise<void> {
    const fetchSpy = vi.spyOn(window, "fetch").mockReturnValue(answer);
    const response = await answer.catch(() => null);
    const json = response === null ? null : vi.spyOn(response, "json");
    await act(async () => {
      renderScreen(onRefresh, error);
      await answer.catch(() => null);
      await Promise.allSettled([json?.mock.results[0]?.value]);
    });
    expect(fetchSpy).toHaveBeenCalledExactlyOnceWith(
      "/app-version.json",
      expect.objectContaining({ cache: "no-store" }),
    );
    if (json !== null) expect(json).toHaveBeenCalledOnce();
  }

  function live(body: string): Promise<Response> {
    return Promise.resolve(new Response(body));
  }

  it.each([
    {
      version: "2.0.0",
      error: new Error("render failed"),
      title: "Traycer was updated",
      advice: "Reload to continue.",
    },
    {
      version: "1.0.0",
      error: new WebViewLoadError(
        new TypeError("Failed to fetch dynamically imported module"),
      ),
      title: "Traycer couldn't load this page",
      advice: "Check your connection and reload.",
    },
  ])(
    "shows '$title' and reloads the page itself",
    async ({ version, error, title, advice }) => {
      setWebApp(true);
      vi.stubEnv("VITE_APP_VERSION", "1.0.0");
      const reload = vi.fn();
      Object.defineProperty(window, "location", {
        configurable: true,
        writable: true,
        value: { ...window.location, reload },
      });
      __getOpenEpicRegistryForTests().acquire("epic-error-updated", () =>
        buildDirtyHandle("epic-error-updated"),
      );
      const onRefresh = vi.fn();

      await renderAnswered(
        live(JSON.stringify({ open: true, version })),
        onRefresh,
        error,
      );

      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.getByText(advice)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      expect(reload).toHaveBeenCalledOnce();
      // The browser's own question covers unsaved work: no in-app one.
      expect(onRefresh).not.toHaveBeenCalled();
      expect(screen.queryByText("You have unsynced changes.")).toBeNull();
    },
  );

  it.each([
    ["the same version", () => live('{"open":true,"version":"1.0.0"}')],
    ["a closed site", () => live('{"open":false,"version":"2.0.0"}')],
    ["an HTML page", () => live("<!doctype html>")],
    ["no answer", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("stays as it is for %s", async (_name, answer) => {
    setWebApp(true);
    vi.stubEnv("VITE_APP_VERSION", "1.0.0");
    const onRefresh = vi.fn();

    await renderAnswered(answer(), onRefresh, new Error("render failed"));

    expect(screen.getByText("Something went wrong")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /refresh window/i }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it.each([
    ["off the website", false, "1.0.0"],
    ["in a build with no version", true, ""],
  ])("asks nothing %s", (_name, web, version) => {
    setWebApp(web);
    vi.stubEnv("VITE_APP_VERSION", version);
    const fetchSpy = vi.spyOn(window, "fetch");

    renderScreen(() => undefined, new Error("render failed"));

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
