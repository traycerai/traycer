import {
  enabledOn,
  mountProvidersPage,
  pressThroughNextTask,
  selectProvider,
} from "./t7-environment-providers-test-support";
import { notifyManager } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import { EnvironmentProviderSource } from "@/components/settings/environment/environment-provider-source";
import { CloudModelProvidersSection } from "@/components/settings/environment/cloud-model-providers-section";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import { reachableHost } from "./mcp-skills-test-support";
import {
  configurationItem,
  hostIdsOf,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  TEAM_TEST_VIEWER,
} from "./team-configuration-test-support";

function fillApiKey(input: HTMLElement, value: string): void {
  expect(input).toHaveProperty("disabled", false);
  fireEvent.change(input, { target: { value } });
}

describe("EnvironmentProviderSource T7 invariants, PROVIDER_PACK_ID, 6 provider_options, permissions & model providers", () => {
  it("waits for native discovery before declaring the connected list empty", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {},
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => jsonEnvironmentAnswer({ modelProviderKeys: [] }),
    );
    const base = {
      kind: "host" as const,
      hostId: reachableHost.hostId,
      hostDisplayName: "Mac",
      environmentName: "Acme",
      overrides: [],
      focusKey: null,
      overridesReady: true,
      nativeProviders: [],
      liveClient: null,
      offlineNote: null,
    };
    const section = (nativeDiscovery: "loading" | "ready" | "unavailable") => (
      <CloudModelProvidersSection
        environmentId="env-a"
        providerId="opencode"
        items={[]}
        canEdit
        mode={{ ...base, nativeDiscovery }}
      />
    );
    const view = render(section("loading"), { wrapper: harness.Wrapper });
    await userEvent.click(
      await screen.findByTestId("model-providers-filter-button"),
    );
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: "Connected" }),
    );
    expect(
      await screen.findByText("Checking this host’s connections…"),
    ).toBeTruthy();
    expect(screen.queryByText("No connected model providers.")).toBeNull();
    view.rerender(section("unavailable"));
    expect(
      screen.getByText(
        "No shared credentials match. This host’s connections couldn’t be checked.",
      ),
    ).toBeTruthy();
    view.rerender(section("ready"));
    expect(screen.getByText("No connected model providers.")).toBeTruthy();
  });

  it("supports Cloud Model Providers search, filter, PUT/DELETE API keys, and visibility toggle on OpenCode", async () => {
    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
    ];
    let connectedKeys = [
      { harnessId: "opencode", modelProviderId: "openai", state: "live" },
    ];
    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
        "environment.configuration.items.put": () => ({
          outcome: "saved" as const,
          revision: 2,
        }),
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => jsonEnvironmentAnswer({ modelProviderKeys: connectedKeys }),
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/model-provider-keys/opencode/anthropic",
      () => {
        connectedKeys = [
          ...connectedKeys,
          {
            harnessId: "opencode",
            modelProviderId: "anthropic",
            state: "live",
          },
        ];
        return jsonEnvironmentAnswer({});
      },
    );
    harness.cloudResponses.set(
      "DELETE /api/v3/environments/env-a/model-provider-keys/opencode/openai",
      () => {
        connectedKeys = connectedKeys.filter(
          (row) => row.modelProviderId !== "openai",
        );
        return jsonEnvironmentAnswer({});
      },
    );

    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("OpenCode");
    await userEvent.click(screen.getByRole("tab", { name: "Model providers" }));

    const section = await screen.findByTestId("cloud-model-providers-section");
    expect(
      await within(section).findByRole("button", { name: "Disconnect OpenAI" }),
    ).toBeTruthy();

    // Filter to Connected hides Available Anthropic, and back to All restores it.
    await userEvent.click(screen.getByTestId("model-providers-filter-button"));
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: "Connected" }),
    );
    expect(
      within(section).queryByRole("button", { name: "Connect Anthropic" }),
    ).toBeNull();
    await userEvent.click(screen.getByTestId("model-providers-filter-button"));
    await userEvent.click(
      await screen.findByRole("menuitemradio", { name: "All" }),
    );

    // A successful search with no matching rows has its own recovery message.
    const search = screen.getByTestId("model-providers-search-input");
    await userEvent.type(search, "no-such-provider");
    expect(
      within(section).getByText(
        "No model providers match. Clear the search or change the filter.",
      ),
    ).toBeTruthy();
    await userEvent.clear(search);

    // Search narrows rows.
    await userEvent.type(search, "Anthropic");
    expect(
      within(section).queryByRole("button", { name: "Disconnect OpenAI" }),
    ).toBeNull();
    await userEvent.click(
      within(section).getByRole("button", { name: "Connect Anthropic" }),
    );
    await userEvent.type(
      within(section).getByLabelText("Anthropic API key"),
      "sk-ant-test-key",
    );
    await userEvent.click(
      within(section).getByRole("button", { name: "Save for Acme" }),
    );
    await waitFor(() => {
      const anthropicPut = harness.cloudRequests.find(
        (req) =>
          req.method === "PUT" &&
          req.url.includes("/model-provider-keys/opencode/anthropic"),
      );
      expect(anthropicPut).toBeDefined();
      expect(anthropicPut?.body).toEqual({
        key: "sk-ant-test-key",
        onlyIfAbsent: true,
      });
    });

    await userEvent.clear(search);
    await userEvent.click(
      within(section).getByRole("switch", { name: "Show OpenAI in Traycer" }),
    );
    await userEvent.click(
      within(section).getByRole("button", { name: "Disconnect OpenAI" }),
    );

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.items.put"),
      ).toContainEqual(
        expect.objectContaining({
          kind: "model_provider_config",
          key: "opencode:openai",
          value: { hidden: true },
        }),
      );
      expect(
        harness.cloudRequests.some(
          (req) =>
            req.method === "DELETE" &&
            req.url.includes("/model-provider-keys/opencode/openai"),
        ),
      ).toBe(true);
    });
  });

  it("gates Connect & Save on settled shared keys, blocks Save & Enter when a warm refresh introduces the ID, sends create-only PUTs, and handles 409 provider_key_present safely", async () => {
    async function holdingNotifications(
      run: () => Promise<void>,
    ): Promise<void> {
      const held: Array<() => void> = [];
      notifyManager.setScheduler((callback) => {
        held.push(callback);
      });
      try {
        await run();
      } finally {
        notifyManager.setScheduler((callback) => setTimeout(callback, 0));
        for (const callback of held) callback();
      }
    }

    const items: EnvironmentConfigurationItem[] = [
      configurationItem({
        kind: "provider_enabled",
        key: "opencode",
        value: { enabled: true },
        revision: 1,
      }),
    ];
    let connectedKeys: Array<{
      readonly harnessId: string;
      readonly modelProviderId: string;
      readonly state: "live";
    }> = [];
    let keysMode: "deferred" | "failed" | "live" = "deferred";
    let heldGet = Promise.withResolvers<EnvironmentTransportAnswer>();
    let getRequested = false;

    const harness = await mountProvidersPage({
      items: () => items,
      extraHandlers: {
        "environment.host.list": () => ({ hosts: [] }),
      },
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => {
        getRequested = true;
        if (keysMode === "deferred") {
          return heldGet.promise;
        }
        if (keysMode === "failed") {
          return {
            status: 500,
            text: JSON.stringify({ code: "request_failed" }),
          };
        }
        return jsonEnvironmentAnswer({ modelProviderKeys: connectedKeys });
      },
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/model-provider-keys/opencode/anthropic",
      () => {
        connectedKeys = [
          ...connectedKeys,
          {
            harnessId: "opencode",
            modelProviderId: "anthropic",
            state: "live",
          },
        ];
        return {
          status: 409,
          text: JSON.stringify({
            statusCode: 409,
            code: "provider_key_present",
            error: "raw-server-conflict-detail-77",
          }),
        };
      },
    );
    harness.cloudResponses.set(
      "PUT /api/v3/environments/env-a/model-provider-keys/opencode/mistral",
      () => {
        connectedKeys = [
          ...connectedKeys,
          {
            harnessId: "opencode",
            modelProviderId: "mistral",
            state: "live",
          },
        ];
        return jsonEnvironmentAnswer({});
      },
    );

    const keyPuts = () =>
      harness.cloudRequests.filter(
        (req) =>
          req.method === "PUT" && req.url.includes("/model-provider-keys/"),
      );

    render(<EnvironmentProviderSource />, { wrapper: harness.Wrapper });
    await selectProvider("OpenCode");
    await userEvent.click(screen.getByRole("tab", { name: "Model providers" }));

    const section = await screen.findByTestId("cloud-model-providers-section");
    await waitFor(() => {
      expect(getRequested).toBe(true);
    });

    // 1a. Delayed GET: Connect controls are disabled and send 0 PUTs.
    const connectOpenAiCold = within(section).getByRole("button", {
      name: "Connect OpenAI",
    });
    expect(connectOpenAiCold).toHaveProperty("disabled", true);
    await pressThroughNextTask(() => fireEvent.click(connectOpenAiCold));
    expect(within(section).queryByLabelText("OpenAI API key")).toBeNull();
    expect(keyPuts()).toHaveLength(0);

    // 1b. Failed GET: Connect controls stay disabled and send 0 PUTs.
    keysMode = "failed";
    const modelKeys = hostOverrideQueryKeys.modelProviderKeys(
      "env-a",
      TEAM_TEST_VIEWER,
    );
    await act(async () => {
      await holdingNotifications(async () => {
        heldGet.resolve({
          status: 500,
          text: JSON.stringify({ code: "request_failed" }),
        });
        await harness.queryClient.invalidateQueries({ queryKey: modelKeys });
        expect(harness.queryClient.getQueryState(modelKeys)?.status).toBe(
          "error",
        );
      });
    });
    const connectAfterFailure = within(section).getByRole("button", {
      name: "Connect OpenAI",
    });
    expect(connectAfterFailure).toHaveProperty("disabled", true);
    await pressThroughNextTask(() => fireEvent.click(connectAfterFailure));
    expect(within(section).queryByLabelText("OpenAI API key")).toBeNull();
    expect(keyPuts()).toHaveLength(0);

    expect(within(section).getByRole("status").textContent).toContain(
      "Couldn't read model provider keys.",
    );
    keysMode = "live";
    await userEvent.click(
      within(section).getByRole("button", { name: "Retry" }),
    );
    await waitFor(() => {
      expect(harness.queryClient.getQueryState(modelKeys)?.status).toBe(
        "success",
      );
      expect(keyPuts()).toHaveLength(0);
    });
    const connectOpenAiWarm = await within(section).findByRole("button", {
      name: "Connect OpenAI",
    });
    await waitFor(() => {
      expect(connectOpenAiWarm).toHaveProperty("disabled", false);
    });
    await userEvent.click(connectOpenAiWarm);
    const openAiInput = within(section).getByLabelText("OpenAI API key");
    fillApiKey(openAiInput, "sk-openai-synth-warm-race");
    const openAiSave = within(section).getByRole("button", {
      name: "Save for Acme",
    });
    expect(openAiSave).toHaveProperty("disabled", false);

    // Also verify a pending warm refresh disables Save/input and blocks Enter + Save.
    heldGet = Promise.withResolvers<EnvironmentTransportAnswer>();
    keysMode = "deferred";
    void harness.queryClient.invalidateQueries({
      queryKey: hostOverrideQueryKeys.environment("env-a"),
    });
    await waitFor(() => {
      expect(openAiSave).toHaveProperty("disabled", true);
    });
    const pressEnterAndSave = () => {
      fireEvent.keyDown(openAiInput, { key: "Enter" });
      fireEvent.click(openAiSave);
    };
    await pressThroughNextTask(pressEnterAndSave);
    expect(keyPuts()).toHaveLength(0);

    keysMode = "live";
    heldGet.resolve(jsonEnvironmentAnswer({ modelProviderKeys: [] }));
    await waitFor(() => {
      expect(openAiSave).toHaveProperty("disabled", false);
    });

    // Warm refresh introduces opencode/openai in cache before React re-renders: Enter & Save send 0 PUTs.
    await holdingNotifications(async () => {
      connectedKeys = [
        { harnessId: "opencode", modelProviderId: "openai", state: "live" },
      ];
      await harness.queryClient.invalidateQueries({
        queryKey: hostOverrideQueryKeys.environment("env-a"),
      });
      await pressThroughNextTask(pressEnterAndSave);
      expect(keyPuts()).toHaveLength(0);
    });
    expect(
      await within(section).findByRole("button", { name: "Disconnect OpenAI" }),
    ).toBeTruthy();

    // 3a. Confirmed absence -> create-only PUT with onlyIfAbsent: true + 409 provider_key_present refreshes & shows safe conflict notice.
    await userEvent.click(
      within(section).getByRole("button", { name: "Connect Anthropic" }),
    );
    const anthropicInput = within(section).getByLabelText("Anthropic API key");
    fillApiKey(anthropicInput, "sk-ant-synth-conflict-01");
    expect(anthropicInput).toHaveProperty("value", "sk-ant-synth-conflict-01");
    const anthropicSave = within(section).getByRole("button", {
      name: "Save for Acme",
    });
    expect(anthropicSave).toHaveProperty("disabled", false);
    await userEvent.click(anthropicSave);

    await waitFor(() => {
      expect(keyPuts()).toHaveLength(1);
    });
    expect(
      await within(section).findByText(
        "Changed by another member a moment ago",
      ),
    ).toBeTruthy();
    expect(
      await within(section).findByRole("button", {
        name: "Disconnect Anthropic",
      }),
    ).toBeTruthy();
    expect(keyPuts()[0]?.body).toEqual({
      key: "sk-ant-synth-conflict-01",
      onlyIfAbsent: true,
    });
    expect(document.body.textContent).not.toContain("sk-ant-synth-conflict-01");
    expect(document.body.textContent).not.toContain(
      "raw-server-conflict-detail-77",
    );

    // 3b. Confirmed absence -> one create-only PUT succeeds cleanly and clears conflict notice.
    await userEvent.click(
      within(section).getByRole("button", { name: "Connect Mistral" }),
    );
    fillApiKey(
      within(section).getByLabelText("Mistral API key"),
      "sk-mistral-synth-create-02",
    );
    await userEvent.click(
      within(section).getByRole("button", { name: "Save for Acme" }),
    );

    expect(
      await within(section).findByRole("button", {
        name: "Disconnect Mistral",
      }),
    ).toBeTruthy();
    expect(
      within(section).queryByText("Changed by another member a moment ago"),
    ).toBeNull();
    expect(keyPuts()).toHaveLength(2);
    expect(keyPuts()[1]?.body).toEqual({
      key: "sk-mistral-synth-create-02",
      onlyIfAbsent: true,
    });
    expect(document.body.textContent).not.toContain(
      "sk-mistral-synth-create-02",
    );
  });

  it("drops a Connect draft when edit access is lost and starts empty after access returns", async () => {
    const harness = await mountProvidersPage({
      items: () => [enabledOn("opencode", 1)],
      extraHandlers: {},
    });
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/model-provider-keys",
      () => jsonEnvironmentAnswer({ modelProviderKeys: [] }),
    );
    const page = (role: "editor" | "viewer") => (
      <ConfigurationSourceContext.Provider value={poolSource(role)}>
        <EnvironmentProviderSource />
      </ConfigurationSourceContext.Provider>
    );
    const view = render(page("editor"), { wrapper: harness.Wrapper });
    await selectProvider("OpenCode");
    await userEvent.click(screen.getByRole("tab", { name: "Model providers" }));
    const connect = await screen.findByRole("button", {
      name: "Connect OpenAI",
    });
    await waitFor(() => expect(connect).toHaveProperty("disabled", false));
    await userEvent.click(connect);
    fireEvent.change(screen.getByLabelText("OpenAI API key"), {
      target: { value: "synthetic-connect-draft" },
    });
    expect(
      screen.getByRole("button", { name: "Save for Acme" }),
    ).toHaveProperty("disabled", false);
    view.rerender(page("viewer"));
    expect(screen.queryByLabelText("OpenAI API key")).toBeNull();
    expect(connect).toHaveProperty("disabled", true);
    view.rerender(page("editor"));
    expect(screen.queryByLabelText("OpenAI API key")).toBeNull();
    await userEvent.click(connect);
    expect(screen.getByLabelText("OpenAI API key")).toHaveProperty("value", "");
  });

  it("keeps native removal closed when a pending key refresh resolves with the same native-only provider", async () => {
    const harness = await mountProvidersPage({
      items: () => [],
      extraHandlers: {
        "providers.modelProviderAuth": () => ({ result: { kind: "done" } }),
      },
    });
    const keys = hostOverrideQueryKeys.modelProviderKeys(
      "env-a",
      TEAM_TEST_VIEWER,
    );
    const pendingKeys = Promise.withResolvers<EnvironmentTransportAnswer>();
    const url = "GET /api/v3/environments/env-a/model-provider-keys";
    const empty = jsonEnvironmentAnswer({ modelProviderKeys: [] });
    harness.cloudResponses.set(url, () => empty);
    const native = {
      id: "openai",
      name: "OpenAI",
      sourceLabel: "API key",
      canDisconnect: true,
      configDeclaredCustom: false,
    } as const;
    const baseMode = {
      kind: "host" as const,
      hostId: reachableHost.hostId,
      hostDisplayName: "Mac",
      environmentName: "Acme",
      overrides: [],
      focusKey: null,
      overridesReady: true,
      nativeDiscovery: "ready" as const,
      nativeProviders: [native],
      liveClient: resolveNamedHostClient(
        requireTeamEnvironmentAuthnBinding(),
        reachableHost.hostId,
      ),
      offlineNote: null,
    };
    render(
      <CloudModelProvidersSection
        environmentId="env-a"
        providerId="opencode"
        items={[]}
        canEdit
        mode={baseMode}
      />,
      { wrapper: harness.Wrapper },
    );
    const remove = { name: "Remove OpenAI" };
    await userEvent.click(await screen.findByRole("button", remove));
    expect(
      await screen.findByRole("dialog", { name: "Remove provider" }),
    ).toBeTruthy();

    harness.cloudResponses.set(url, () => pendingKeys.promise);
    const refreshing = harness.queryClient.invalidateQueries({
      queryKey: keys,
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("button", remove)).toBeNull();
    });
    pendingKeys.resolve(empty);
    await refreshing;
    const removeAfterRefresh = await screen.findByRole("button", remove);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(harness.paramsOf("providers.modelProviderAuth")).toEqual([]);
    await userEvent.click(removeAfterRefresh);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(hostIdsOf(harness, "providers.modelProviderAuth")).toEqual([
      reachableHost.hostId,
    ]);
    expect(harness.paramsOf("providers.modelProviderAuth")).toEqual([
      {
        providerId: "opencode",
        action: { action: "disconnect", modelProviderId: "openai" },
      },
    ]);
  });
});
