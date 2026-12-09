import "../../../../../__tests__/test-browser-apis";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeamProviders } from "@/components/settings/environment/team-providers";
import { TeamVariablesAndShells } from "@/components/settings/environment/team-variables-and-shells";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { reachableHost } from "./mcp-skills-test-support";
import { handlers } from "./team-providers-test-support";
import {
  mountTeamPage,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
} from "./team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSelectionAuthorityStore.getState().reset();
});

/** Traycer cloud serves the app: no computer is listed, so the pool serves. */
function serveFromCloud(): void {
  mountTestSelectionAuthority({ hosts: [] });
}

/** The harness's wrapper, with the shell's runner host the sandbox button reads. */
function withRunnerHost(
  Wrapper: (props: { readonly children: ReactNode }) => ReactNode,
) {
  return function WithRunnerHost(props: {
    readonly children: ReactNode;
  }): ReactNode {
    return (
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <Wrapper>{props.children}</Wrapper>
      </RunnerHostProvider>
    );
  };
}

describe("a configuration's host-only content on Traycer cloud with no computer", () => {
  it("offers a sandbox and a computer on Personal's Plans & limits, not the rate-limits line", async () => {
    serveFromCloud();
    const harness = mountTeamPage(personalPoolSource(), {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [] }),
    });
    render(<TeamProviders />, { wrapper: withRunnerHost(harness.Wrapper) });

    await userEvent.click(
      await screen.findByRole("tab", { name: "Plans & limits" }),
    );
    const panel = screen.getByRole("tabpanel");
    expect(
      await within(panel).findByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Rate limits need a host running/)).toBeNull();
  });

  it("offers a sandbox and a computer in place of Personal's live-values line", async () => {
    serveFromCloud();
    const harness = mountTeamPage(personalPoolSource(), {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [] }),
    });
    render(<TeamVariablesAndShells />, {
      wrapper: withRunnerHost(harness.Wrapper),
    });

    expect(
      await screen.findByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Live values need a host running/)).toBeNull();
  });

  it("keeps a team's rate-limits line and offers it no sandbox", async () => {
    serveFromCloud();
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers(() => []),
      "environment.host.list": () => ({ hosts: [] }),
    });
    render(<TeamProviders />, { wrapper: withRunnerHost(harness.Wrapper) });

    await userEvent.click(
      await screen.findByRole("tab", { name: "Plans & limits" }),
    );
    await waitFor(() => {
      expect(
        within(screen.getByRole("tabpanel")).getByText(
          /Rate limits need a host running Acme/,
        ),
      ).toBeTruthy();
    });
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
  });

  it("keeps Personal's line when the only listed computer is a stopped sandbox, and offers no second one", async () => {
    serveFromCloud();
    const harness = mountTeamPage(personalPoolSource(), {
      ...handlers(() => []),
      "environment.host.list": () => ({
        hosts: [{ ...reachableHost, kind: "sandbox", reachable: false }],
      }),
    });
    render(<TeamVariablesAndShells />, {
      wrapper: withRunnerHost(harness.Wrapper),
    });

    expect(
      await screen.findByText(/No computer running this team can be reached\./),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
  });
});
