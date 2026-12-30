import {
  mountShell,
  PersistentVisit,
  openProviderLink,
  findSettingsElement,
  preparePersonalHosts,
} from "./hosts-moved-computer-fixture";
import { configurationItem } from "../../environment/__tests__/team-configuration-test-support";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import { openHostSettings } from "@/stores/settings/hosts-page-store";
import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  render,
  screen,
} from "@testing-library/react";
import {
  PERSONAL_ENV,
  WINDOW_HOST_ID,
  OTHER_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { settingsOverlayModule } from "@/stores/tabs/overlays/settings";

async function openVisit(host: boolean) {
  const shell = mountShell(undefined);
  preparePersonalHosts();
  render(shell.tree());
  await findSettingsElement("host-settings-source");
  if (host)
    act(() =>
      useSettingsHostScopeStore
        .getState()
        .editHost("personal", { hostId: OTHER_HOST_ID, name: "D name" }),
    );
  return shell.harness;
}

afterEach(() => {
  cleanup();
});

describe("provider settings links keep their host target", () => {
  describe.each([false, true])("with prior host mode %s", (host) => {
    it.each(["ready", "missing", "failed"])(
      "keeps Set up CLI on the requested computer when %s",
      async (state) => {
        await openVisit(host);
        if (state === "failed") {
          const directory = world.options;
          if (directory === null)
            throw new Error("Host directory did not load");
          world.options = { ...directory, hosts: [], listsFailed: true };
        }
        openProviderLink(
          state === "missing" ? "missing-host" : WINDOW_HOST_ID,
          { harnessId: "codex", tab: "general" },
        );
        if (state === "ready") {
          await findSettingsElement("host-providers-tab");
          expect(
            screen.getByTestId("settings-scope-host").textContent,
          ).toContain("window-box");
          expect(
            await screen.findByRole("tab", {
              name: "CLI & Args",
              selected: true,
            }),
          ).toBeTruthy();
          expect(
            screen.getByRole("button", { name: /^Codex/, current: true }),
          ).toBeTruthy();
        } else {
          if (state === "failed")
            await screen.findByRole("button", { name: "Try again" });
          else await screen.findByText(/This host isn’t available/);
          expect(screen.queryByTestId("host-providers-tab")).toBeNull();
          expect(
            screen.queryByRole("button", { name: "Environment" }),
          ).toBeNull();
        }
      },
    );
  });

  it.each([
    { name: "Manage variables", focusTab: "env", tab: "Env" },
    { name: "Permissions", focusTab: "permissions", tab: "Permissions" },
  ])("opens chat $name in the environment", async ({ focusTab, tab }) => {
    await openVisit(true);
    openProviderLink(null, { harnessId: "claude", tab: focusTab });
    await screen.findByRole("tab", { name: tab, selected: true });
    expect(
      screen.getByRole("button", { name: /^Claude Code/, current: true }),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-providers-tab")).toBeNull();
  });

  it("lets the later provider link win while the earlier host target is unresolved", async () => {
    await openVisit(false);
    const directory = world.options;
    if (directory === null) throw new Error("Host directory did not load");
    world.options = {
      ...directory,
      hosts: [],
      listsResolved: false,
      isLoading: true,
    };
    openProviderLink(OTHER_HOST_ID, { harnessId: "codex", tab: "general" });
    await screen.findByRole("status", { name: "Loading hosts" });
    world.options = directory;
    act(() =>
      openHostSettings({
        scopeKey: "personal",
        hostName: "window-box",
        hostId: WINDOW_HOST_ID,
        section: "providers",
        hostField: {
          providerId: "claude-code",
          segment: "env",
          environmentTab: null,
        },
      }),
    );
    await findSettingsElement("host-providers-tab");
    await screen.findByRole("tab", { name: "Env", selected: true });
    expect(
      screen.getByRole("button", { name: /^Claude Code/, current: true }),
    ).toBeTruthy();
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "window-box",
    );
  });

  it.each([
    { destination: "present", hostId: WINDOW_HOST_ID },
    { destination: "missing", hostId: "missing-host" },
  ])(
    "keeps Usage Manage provider on the $destination save destination",
    async ({ hostId }) => {
      const harness = await openVisit(false);
      const path = `/api/v3/environments/${PERSONAL_ENV}/host-overrides/${WINDOW_HOST_ID}/provider_options`;
      harness.cloudResponses.set(`PUT ${path}`, () =>
        jsonEnvironmentAnswer({ items: [] }),
      );
      openProviderLink(hostId, {
        harnessId: "codex",
      });
      if (hostId === WINDOW_HOST_ID) {
        await findSettingsElement("host-providers-tab");
        await screen.findByRole("tab", { name: "CLI & Args", selected: true });
        expect(
          screen.getByRole("button", { name: /^Codex/, current: true }),
        ).toBeTruthy();
        fireEvent.click(
          await screen.findByTestId("cloud-provider-native-subagents-switch"),
        );
        await waitFor(() =>
          expect(
            harness.cloudRequests
              .filter((r) => r.method === "PUT")
              .map((r) => new URL(r.url).pathname),
          ).toEqual([path]),
        );
      } else {
        await screen.findByText(/This host isn’t available/);
        expect(screen.queryByTestId("host-providers-tab")).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Environment" }),
        ).toBeNull();
        expect(harness.cloudRequests.filter((r) => r.method === "PUT")).toEqual(
          [],
        );
      }
    },
  );
  it("promotes OpenCode Model Providers immediately and keeps it selected through Variables", async () => {
    const shell = mountShell(undefined);
    preparePersonalHosts();
    shell.harness.cloudResponses.set(
      `GET /api/v3/environments/${PERSONAL_ENV}/items`,
      () =>
        jsonEnvironmentAnswer({
          items: [
            configurationItem({
              kind: "provider_enabled",
              key: "opencode",
              value: { enabled: true },
              revision: 1,
            }),
          ],
        }),
    );
    const view = render(
      <PersistentVisit surface="modal">{shell.tree()}</PersistentVisit>,
    );
    await findSettingsElement("host-settings-source");
    openProviderLink(WINDOW_HOST_ID, {
      harnessId: "opencode",
      tab: "modelProviders",
    });
    await screen.findByRole("tab", { name: "Model Providers", selected: true });
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "window-box",
    );
    expect(
      screen.getByRole("button", { name: /^OpenCode/, current: true }),
    ).toBeTruthy();

    act(() => settingsOverlayModule.promotion?.prepare());
    view.rerender(<PersistentVisit surface={null}>{null}</PersistentVisit>);
    view.rerender(
      <PersistentVisit surface="tab">{shell.tabTree()}</PersistentVisit>,
    );
    await screen.findByRole("tab", { name: "Model Providers", selected: true });
    expect(
      screen.getByRole("button", { name: /^OpenCode/, current: true }),
    ).toBeTruthy();

    fireEvent.click(await findSettingsElement("settings-sidebar-item-shell"));
    await findSettingsElement("host-variables-tab");
    expect(screen.getByTestId("settings-scope-host").textContent).toContain(
      "window-box",
    );
    fireEvent.click(
      await findSettingsElement("settings-sidebar-item-providers"),
    );
    await screen.findByRole("tab", { name: "Model Providers", selected: true });
    expect(
      screen.getByRole("button", { name: /^OpenCode/, current: true }),
    ).toBeTruthy();
  });
  it("keeps a connector link on its off provider without a focus key", async () => {
    const shell = mountShell(undefined);
    preparePersonalHosts();
    shell.harness.cloudResponses.set(
      `GET /api/v3/environments/${PERSONAL_ENV}/items`,
      () =>
        jsonEnvironmentAnswer({
          items: [
            configurationItem({
              kind: "provider_enabled",
              key: "claude",
              value: { enabled: false },
              revision: 1,
            }),
          ],
        }),
    );
    render(shell.tree());
    await findSettingsElement("host-settings-source");
    act(() =>
      openHostSettings({
        scopeKey: "personal",
        hostName: "window-box",
        section: "providers",
        hostId: WINDOW_HOST_ID,
        hostField: {
          providerId: "claude-code",
          segment: "connectors",
          environmentTab: null,
        },
      }),
    );
    expect(
      await screen.findByText("Claude Code is off on window-box."),
    ).toBeTruthy();
  });
});
