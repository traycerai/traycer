import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { afterEach, describe, expect, it } from "vitest";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { WireframeFullscreenDialog } from "../wireframe-fullscreen-dialog";

afterEach(cleanup);

describe("WireframeFullscreenDialog", () => {
  it("opens with focus on the dialog itself, not on Copy HTML", async () => {
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://auth.traycer.test/sign-in",
      authnBaseUrl: "https://auth.traycer.test",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RunnerHostContext.Provider value={runnerHost}>
          <WireframeFullscreenDialog
            open
            onOpenChange={() => undefined}
            htmlContent="<p>hello</p>"
            title="Login screen"
          />
        </RunnerHostContext.Provider>
      </QueryClientProvider>,
    );

    const dialog = await screen.findByRole("dialog");

    // Radix would focus Copy HTML, the first header button, and open its tooltip.
    expect(document.activeElement).toBe(dialog);
  });
});
