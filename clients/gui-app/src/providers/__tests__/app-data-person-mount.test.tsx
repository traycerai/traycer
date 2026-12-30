// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://app.traycer.ai/" }
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { setHostedSignIn } from "@/lib/auth/hosted-sign-in";
import { AppDataPersonMount } from "@/providers/app-data-person-mount";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

const HINT =
  "traycer_web_app=1; Domain=traycer.ai; Path=/; Secure; SameSite=Lax; Max-Age=2592000";

const runnerHost = new MockRunnerHost({
  signInUrl: "https://traycer.ai",
  authnBaseUrl: "https://authn.traycer.ai",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

/** One signed-in start of the hosted app. */
function start(): void {
  render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <AppDataPersonMount />
    </RunnerHostProvider>,
  );
  cleanup();
}

describe("the website's signed-in start", () => {
  afterEach(() => {
    setHostedSignIn(false);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("sets the hint traycer.ai reads, and renews it on the next start", () => {
    const written = vi.spyOn(Document.prototype, "cookie", "set");
    setHostedSignIn(true);
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-1", userName: "A", email: "a@example.invalid" },
      contextMetadata: { userId: "user-1", username: "A" },
    });

    start();
    start();

    expect(written.mock.calls).toEqual([[HINT], [HINT]]);
    expect(document.cookie).toContain("traycer_web_app=1");
  });
});
