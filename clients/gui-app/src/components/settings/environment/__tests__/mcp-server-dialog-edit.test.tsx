import {
  appQueryClients,
  captureMutationObservers,
  captureConsoleOutput,
  mountTeamPage,
  rejectMcpPutResponse,
  PUT_1_1,
  negotiate,
  secret,
  handlers,
  SAVED,
  openServerCard,
  openAdd,
  choose,
  withAppQueryClient,
  FAKE_TEAM_MCP_PAT,
  containsTeamPat,
  mutationCacheContainsTeamPat,
  requestContainsTeamPat,
} from "./mcp-server-dialog-test-support";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { EnvironmentMcpServerCredentialV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  initialMcpServerForm,
  mcpServerSave,
} from "@/components/settings/environment/mcp-server-form";
import { useConfigurationMcpServerSave } from "@/hooks/environment/team/use-mcp-servers";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { declaredServer } from "./mcp-skills-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  personalPoolSource,
  poolSource,
} from "./team-configuration-test-support";

describe("The MCP server dialog", () => {
  it.each([
    { settles: "successfully" as const, fail: false },
    { settles: "with an error" as const, fail: true },
  ])(
    "sends a typed PAT from the real mutation hook and retains none after it settles $settles",
    async ({ fail }) => {
      const consoleOutput = captureConsoleOutput();
      negotiate(PUT_1_1);
      const queryClient = createAppQueryClient();
      appQueryClients.push(queryClient);
      const observers = captureMutationObservers(queryClient);
      const routes = handlers({ servers: [], secrets: [], answer: SAVED });
      const harness = mountTeamPage(personalPoolSource(), routes);
      if (fail) rejectMcpPutResponse();
      await waitFor(() =>
        expect(useAuthStore.getState().status).toBe("signed-in"),
      );
      const { result, unmount } = renderHook(
        () => {
          const submitted =
            useSubmittedSecretInput<EnvironmentMcpServerCredentialV11>(
              "MCP server input is unavailable.",
            );
          return {
            input: submitted,
            mutation: useConfigurationMcpServerSave(submitted.read, false),
          };
        },
        { wrapper: withAppQueryClient(harness, queryClient) },
      );
      // The harness wrapper mounts its children once its sign-in is ingested.
      await waitFor(() => expect(result.current).not.toBeNull());
      const request = mcpServerSave(
        {
          ...initialMcpServerForm(null),
          name: "github",
          url: "https://api.acme.test/mcp",
        },
        null,
        "env-personal",
        null,
      );
      const observations = { rejectionContainsPat: false };
      await act(async () => {
        result.current.input.set({ kind: "pat", pat: FAKE_TEAM_MCP_PAT });
        try {
          await result.current.mutation.mutateAsync(request);
        } catch (error) {
          observations.rejectionContainsPat = containsTeamPat(error);
        }
      });
      await waitFor(() =>
        expect(result.current.mutation.status).toBe(fail ? "error" : "success"),
      );
      const retainedMutation = queryClient.getMutationCache().getAll().at(-1);
      if (retainedMutation === undefined)
        throw new Error("Team MCP mutation was not retained");
      const mutationFn = retainedMutation.options.mutationFn;
      if (mutationFn === undefined)
        throw new Error("Team MCP mutation has no mutation function");
      const putCallCount = harness.paramsOf(
        "environment.configuration.mcpServers.put",
      ).length;
      let replayRefused = false;
      let replayErrorContainsPat = false;
      try {
        await mutationFn(request, {
          client: queryClient,
          meta: retainedMutation.options.meta,
          mutationKey: retainedMutation.options.mutationKey ?? [],
        });
      } catch (error) {
        replayRefused =
          error instanceof Error &&
          error.message === "MCP server input is unavailable.";
        replayErrorContainsPat = containsTeamPat(error);
      }
      const outgoingRequest = harness.paramsOf(
        "environment.configuration.mcpServers.put",
      )[0];
      expect(
        requestContainsTeamPat(outgoingRequest) &&
          retainedMutation.state.status === (fail ? "error" : "success") &&
          !mutationCacheContainsTeamPat(queryClient, observers) &&
          !containsTeamPat(consoleOutput) &&
          !containsTeamPat(result.current) &&
          !observations.rejectionContainsPat &&
          replayRefused &&
          !replayErrorContainsPat &&
          harness.paramsOf("environment.configuration.mcpServers.put")
            .length === putCallCount,
      ).toBe(true);
      unmount();
      expect({
        mutationCacheSecretFree: !mutationCacheContainsTeamPat(
          queryClient,
          observers,
        ),
        hookResultSecretFree: !containsTeamPat(result.current),
        logsSecretFree: !containsTeamPat(consoleOutput),
      }).toEqual({
        mutationCacheSecretFree: true,
        hookResultSecretFree: true,
        logsSecretFree: true,
      });
    },
  );

  it.each([
    { variable: "GITHUB_TOKEN", phrase: "a secret for GITHUB_TOKEN" },
    { variable: "", phrase: "a secret" },
  ])(
    "refuses a secret on a command server, saying $phrase, and keeps Add disabled",
    async ({ variable, phrase }) => {
      negotiate(PUT_1_1);
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers({ servers: [], secrets: [], answer: SAVED }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const dialog = await openAdd();

      await choose(dialog, "Server type", "Command");
      await userEvent.type(within(dialog).getByLabelText("Name"), "local");
      await userEvent.type(within(dialog).getByLabelText("Command"), "npx");
      await choose(dialog, "Credential", "Secret");
      if (variable.length > 0) {
        await userEvent.type(
          within(dialog).getByLabelText("Variable name"),
          variable,
        );
      }

      expect(
        within(dialog).getByText(
          `A server that runs as a command can't use ${phrase}. Add the server without it, or choose Remote if the server has a web address.`,
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole("button", { name: "Add" }),
      ).toHaveProperty("disabled", true);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toHaveLength(0);
    },
  );

  it("keeps the arguments a command edit did not touch", async () => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        servers: [
          declaredServer({
            serverId: "srv-2",
            name: "local",
            transport: "stdio",
            url: null,
            command: " /usr/bin/server ",
            args: ["--label", " padded ", ""],
          }),
        ],
        secrets: [],
        answer: SAVED,
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await openServerCard("local");
    const command = screen.getByLabelText("Command for local");
    expect(command).toHaveProperty("value", " /usr/bin/server ");
    await userEvent.type(command, "x");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toHaveLength(1);
    });
    expect(
      harness.paramsOf("environment.configuration.mcpServers.put")[0],
    ).toMatchObject({
      serverId: "srv-2",
      name: "local",
      command: "/usr/bin/server x",
      args: ["--label", " padded ", ""],
    });
  });

  it("saves a disabled server's endpoint edit with its id and no toggles or providers, and never switches it on", async () => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        servers: [
          declaredServer({ serverId: "srv-1", name: "github", item: null }),
        ],
        secrets: [],
        answer: SAVED,
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await openServerCard("github");
    const endpoint = screen.getByLabelText("Endpoint URL for github");
    expect(endpoint).toHaveProperty("value", "https://github.invalid/mcp");
    await userEvent.type(endpoint, "x");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toHaveLength(1);
    });
    expect(
      harness.paramsOf("environment.configuration.mcpServers.put")[0],
    ).toMatchObject({
      serverId: "srv-1",
      name: "github",
      url: "https://github.invalid/mcpx",
      toolToggles: {},
      offFor: [],
    });
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toHaveLength(0);
  });

  it("saves an endpoint edit that leaves the sign-in unchanged, keeping the item's toggles and providers", async () => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        servers: [
          declaredServer({
            serverId: "srv-1",
            name: "github",
            env: ["GITHUB_TOKEN"],
            credential: {
              kind: "secret",
              secretId: "acme-key",
              secretName: "acme-key",
              owned: false,
            },
            item: {
              key: "github",
              revision: 4,
              toolToggles: { claude: { search: false } },
              offFor: ["codex"],
            },
          }),
        ],
        secrets: [],
        answer: SAVED,
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await openServerCard("github");
    const endpoint = screen.getByLabelText("Endpoint URL for github");
    expect(endpoint).toHaveProperty("value", "https://github.invalid/mcp");
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
    await userEvent.type(endpoint, "x");
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toEqual([
        {
          environmentId: "env-a",
          serverId: "srv-1",
          name: "github",
          transport: "http",
          url: "https://github.invalid/mcpx",
          command: null,
          args: [],
          env: ["GITHUB_TOKEN"],
          toolToggles: { claude: { search: false } },
          offFor: ["codex"],
          credential: { kind: "unchanged" },
        },
      ]);
    });
  });

  it("names the secret and every host it is sent to when the server's address is refused", async () => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        servers: [],
        secrets: [
          secret("acme-key", {
            name: "Acme key",
            destinations: ["x.com:443", "y.com:443"],
          }),
        ],
        answer: { outcome: "refused", reason: "secret_destination_mismatch" },
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const dialog = await openAdd();

    await userEvent.type(within(dialog).getByLabelText("Name"), "github");
    await userEvent.type(
      within(dialog).getByLabelText("Web address"),
      "https://x.com/mcp",
    );
    await choose(dialog, "Credential", "Secret");
    await choose(dialog, "Secret", "Acme key");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));

    expect(
      await within(dialog).findByText(
        "Acme key is only ever sent to x.com and y.com, not to this server's address. Pick another secret, or add one for this address.",
      ),
    ).toBeTruthy();
  });

  it.each([
    {
      configuration: "Personal",
      source: personalPoolSource(),
      answer: { outcome: "refused" as const, reason: "name_taken" },
      line: "Personal already has a server named github. Pick another name.",
    },
    {
      configuration: "Acme",
      source: poolSource("editor"),
      answer: { outcome: "refused" as const, reason: "name_taken" },
      line: "Acme already has a server named github. Pick another name.",
    },
    {
      configuration: "Acme",
      source: poolSource("editor"),
      answer: { outcome: "forbidden" as const, reason: null },
      line: "You no longer have access to change these settings.",
    },
  ])(
    "keeps the dialog open and says why when $configuration's answer is $answer.outcome ($answer.reason)",
    async ({ source, answer, line }) => {
      negotiate(PUT_1_1);
      const harness = mountTeamPage(
        source,
        handlers({ servers: [], secrets: [], answer }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const dialog = await openAdd();

      await userEvent.type(within(dialog).getByLabelText("Name"), "github");
      await userEvent.type(
        within(dialog).getByLabelText("Web address"),
        "https://api.acme.test/mcp",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Add" }),
      );

      expect(await within(dialog).findByText(line)).toBeTruthy();
      expect(screen.getByRole("dialog")).toBe(dialog);
    },
  );
});
