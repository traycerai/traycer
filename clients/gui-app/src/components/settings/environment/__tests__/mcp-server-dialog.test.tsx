import {
  mountTeamPage,
  rejectMcpPutResponse,
  PUT_1_1,
  negotiate,
  secret,
  handlers,
  SAVED,
  openAdd,
  choose,
  fillPersonalPatTarget,
  submitPersonalPat,
  FAKE_TEAM_MCP_PAT,
  personalPatRequestMatches,
} from "./mcp-server-dialog-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { onlineManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import { environmentMutationKeys } from "@/lib/query-keys";
import { expectFocusRingInset } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";
import {
  controlTeamSignIn,
  TEAM_TEST_VIEWER,
} from "./team-configuration-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  authnAnswer,
  personalPoolSource,
  poolSource,
} from "./team-configuration-test-support";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { authnSecretsList } from "./team-environment-cloud-handlers";

const SECRETS_KEY = "GET /api/v3/environments/env-a/secrets";
const SHARED_ID = "10000000-0000-4000-8000-000000000001";

describe("The MCP server dialog", () => {
  it.each([{ source: personalPoolSource() }, { source: poolSource("editor") }])(
    "adds a custom connector with no scope picker",
    async ({ source }) => {
      negotiate(PUT_1_1);
      const harness = mountTeamPage(
        source,
        handlers({ servers: [], secrets: [], answer: SAVED }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

      const dialog = await openAdd();
      const scroller = dialog.querySelector("div.overflow-y-auto");
      if (scroller === null) throw new Error("expected the MCP form scroller");
      expectFocusRingInset(scroller, ["-m-1", "p-1"]);

      expect(
        within(dialog).getByRole("heading", { name: "Add custom connector" }),
      ).toBeTruthy();
      expect(
        within(dialog).queryByText(
          "It reaches every provider on every host running this environment.",
        ),
      ).toBeNull();
      expect(
        within(dialog)
          .getAllByRole("combobox")
          .map((box) => box.getAttribute("aria-label")),
      ).toEqual(["Server type", "Credential"]);
    },
  );

  it("sends a create with no sign-in for every provider", async () => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: [], secrets: [], answer: SAVED }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const dialog = await openAdd();

    await userEvent.type(within(dialog).getByLabelText("Name"), " github ");
    await userEvent.type(
      within(dialog).getByLabelText("Web address"),
      "https://api.acme.test/mcp",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toEqual([
        {
          environmentId: "env-a",
          serverId: null,
          name: "github",
          transport: "http",
          url: "https://api.acme.test/mcp",
          command: null,
          args: [],
          env: [],
          toolToggles: {},
          offFor: [],
          credential: { kind: "none" },
        },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it.each([
    "https://api.githubcopilot.com/mcp",
    "https://api.githubcopilot.com/mcp/",
    "https://api.githubcopilot.com/mcp/readonly",
    "https://API.GITHUBCOPILOT.COM./mcp",
    "https://api.githubcopilot.com//mcp",
    "https://api.githubcopilot.com/%6dcp/x",
    "https://api.githubcopilot.com/%256dcp",
    "https://api.githubcopilot.com:443/mcp?tools=all#top",
    "https://user:secret@api.githubcopilot.com/mcp",
    "http://api.githubcopilot.com/mcp",
  ])(
    "keeps the reserved GitHub endpoint out of a custom connector: %s",
    async (address) => {
      negotiate(PUT_1_1);
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers({ servers: [], secrets: [], answer: SAVED }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const dialog = await openAdd();

      await userEvent.type(within(dialog).getByLabelText("Name"), "gh");
      await userEvent.type(
        within(dialog).getByLabelText("Web address"),
        address,
      );

      expect(
        within(dialog).getByText("Connect GitHub in Connectors."),
      ).toBeTruthy();
      expect(within(dialog).queryByLabelText("Credential")).toBeNull();
      expect(
        within(dialog).getByRole("button", { name: "Add" }),
      ).toHaveProperty("disabled", true);
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toEqual([]);
    },
  );

  it.each([
    "https://api.githubcopilot.com/other",
    "https://api.githubcopilot.com.example.test/mcp",
    "https://api.githubcopilot.example.test/mcp",
  ])("still adds a custom connector at %s", async (address) => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: [], secrets: [], answer: SAVED }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const dialog = await openAdd();

    await userEvent.type(within(dialog).getByLabelText("Name"), "gh");
    await userEvent.type(within(dialog).getByLabelText("Web address"), address);

    expect(
      within(dialog).queryByText("Connect GitHub in Connectors."),
    ).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Add" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("tells the next account nothing, and sends nothing as them, when the window switched while the save was held", async () => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: [], secrets: [], answer: SAVED }),
    );
    const signIn = controlTeamSignIn(harness);
    signIn.switchTo(TEAM_TEST_VIEWER);
    const toastError = vi.spyOn(toast, "error");
    onTestFinished(() => toastError.mockRestore());
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const dialog = await openAdd();
    await userEvent.type(within(dialog).getByLabelText("Name"), "github");
    await userEvent.type(
      within(dialog).getByLabelText("Web address"),
      "https://api.acme.test/mcp",
    );
    onlineManager.setOnline(false);
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(harness.queryClient.isMutating()).toBeGreaterThan(0),
    );

    signIn.switchTo("user-b");
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));

    expect(toastError).not.toHaveBeenCalled();
    expect(screen.queryByText("Couldn't save this server.")).toBeNull();
    expect(
      harness.paramsOf("environment.configuration.mcpServers.put"),
    ).toEqual([]);
  });

  it("says who can read a picked secret by what computers get of it, once the server gives them secrets", async () => {
    negotiate(PUT_1_1);
    const secrets = [
      secret(SHARED_ID, { name: "shared-key" }),
      secret("10000000-0000-4000-8000-000000000002", { name: "sandbox-key" }),
    ];
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({ servers: [], secrets, answer: SAVED }),
    );
    harness.cloudResponses.set(`${SECRETS_KEY}/capabilities`, () =>
      authnAnswer(200, {
        environmentSecretsWrite: false,
        networkPolicy: null,
        environmentSecretsReachComputers: true,
      }),
    );
    harness.cloudResponses.set(SECRETS_KEY, (request) => {
      const list = authnSecretsList({ secrets, removed: [] });
      const include = new URL(request.url).searchParams.get("include") ?? "";
      if (!include.split(",").includes("computers")) {
        return authnAnswer(200, list);
      }
      return authnAnswer(200, {
        ...list,
        secrets: list.secrets.map((row) => ({
          ...row,
          computerRelease: row.id === SHARED_ID ? "released" : "not_a_variable",
        })),
      });
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const dialog = await openAdd();
    await userEvent.type(
      within(dialog).getByLabelText("Web address"),
      "https://api.acme.test/mcp",
    );
    await choose(dialog, "Credential", "Secret");
    expect(
      await within(dialog).findByText("Pick or add a secret."),
    ).toBeTruthy();

    const stored =
      "Stored encrypted in Traycer's cloud. This environment's sandboxes and connected services use it without seeing it";
    await choose(dialog, "Secret", "shared-key");
    expect(
      await within(dialog).findByText(
        `${stored}. Anyone who can run work on one of its computers can read it.`,
      ),
    ).toBeTruthy();
    await choose(dialog, "Secret", "sandbox-key");
    expect(
      await within(dialog).findByText(
        `${stored}; no computer receives the value.`,
      ),
    ).toBeTruthy();
    // No computer of a team gets a token added here.
    await choose(dialog, "Secret", "Add a secret");
    expect(
      within(dialog).getByText(`${stored}; no computer receives the value.`),
    ).toBeTruthy();
  });

  it.each([
    {
      read: "fails",
      answer: () =>
        Promise.resolve(
          authnAnswer(500, { code: "unavailable", error: "Unavailable" }),
        ),
    },
    {
      read: "is still out",
      answer: () => new Promise<EnvironmentTransportAnswer>(() => undefined),
    },
  ])(
    "keeps today's sentences while the capabilities read $read",
    async ({ answer }) => {
      negotiate(PUT_1_1);
      const harness = mountTeamPage(
        poolSource("editor"),
        handlers({
          servers: [],
          secrets: [secret("shared-key", {})],
          answer: SAVED,
        }),
      );
      const asked = vi.fn(answer);
      harness.cloudResponses.set(`${SECRETS_KEY}/capabilities`, asked);
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      const dialog = await openAdd();
      await userEvent.type(
        within(dialog).getByLabelText("Web address"),
        "https://api.acme.test/mcp",
      );
      await choose(dialog, "Credential", "Secret");
      await choose(dialog, "Secret", "shared-key");
      await waitFor(() => expect(asked).toHaveBeenCalled());
      expect(
        within(dialog).getByText(
          "Pick or add a secret. It is sent only to this server's address.",
        ),
      ).toBeTruthy();
      expect(
        within(dialog).getByText(
          "Stored encrypted in Traycer's cloud. This environment's sandboxes and connected services use it without seeing it; no computer receives the value.",
        ),
      ).toBeTruthy();
    },
  );

  it("offers only the unrevoked secrets sent to the address, plus Add a secret, and binds the one picked", async () => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      poolSource("editor"),
      handlers({
        servers: [],
        secrets: [
          secret("acme-key", {}),
          secret("revoked-key", { revoked: true }),
          secret("elsewhere-key", { destinations: ["other.test:443"] }),
        ],
        answer: SAVED,
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const dialog = await openAdd();

    await userEvent.type(within(dialog).getByLabelText("Name"), "github");
    await userEvent.type(
      within(dialog).getByLabelText("Web address"),
      "https://api.acme.test/mcp",
    );
    await choose(dialog, "Credential", "Secret");
    expect(
      within(dialog).getByText(
        "Pick or add a secret. It is sent only to this server's address.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Stored encrypted in Traycer's cloud. This environment's sandboxes and connected services use it without seeing it; no computer receives the value.",
      ),
    ).toBeTruthy();
    await userEvent.click(
      within(dialog).getByRole("combobox", { name: "Secret" }),
    );
    expect(
      (await screen.findAllByRole("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["acme-key", "Add a secret"]);
    await userEvent.click(screen.getByRole("option", { name: "acme-key" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));

    await waitFor(() => {
      expect(
        harness.paramsOf("environment.configuration.mcpServers.put"),
      ).toMatchObject([
        {
          serverId: null,
          credential: { kind: "secret", secretId: "acme-key" },
        },
      ]);
    });
  });

  it("says the secrets could not be read to pick from, and Retry brings them into the select", async () => {
    negotiate(PUT_1_1);
    // The page's own list joins this read, so it fails only after the page has loaded.
    let failing = false;
    const harness = mountTeamPage(poolSource("editor"), {
      ...handlers({ servers: [], secrets: [], answer: SAVED }),
      "environment.secrets.list": () => {
        if (failing) throw new Error("host unavailable");
        return { secrets: [secret("acme-key", {})], removed: [] };
      },
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await screen.findByRole("button", { name: "Add custom" });
    failing = true;
    const dialog = await openAdd();

    await userEvent.type(
      within(dialog).getByLabelText("Web address"),
      "https://api.acme.test/mcp",
    );
    await choose(dialog, "Credential", "Secret");

    expect((await within(dialog).findByRole("status")).textContent).toBe(
      "Couldn't read the secrets to pick from.Retry",
    );

    failing = false;
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Retry" }),
    );
    await userEvent.click(
      within(dialog).getByRole("combobox", { name: "Secret" }),
    );

    expect(
      (await screen.findAllByRole("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["acme-key", "Add a secret"]);
  });

  it("takes a typed value from the picker's Add a secret, and sends it as the PAT", async () => {
    negotiate(PUT_1_1);
    const harness = mountTeamPage(
      personalPoolSource(),
      handlers({ servers: [], secrets: [], answer: SAVED }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const dialog = await openAdd();

    await fillPersonalPatTarget(dialog);
    await choose(dialog, "Secret", "Add a secret");

    expect(
      within(dialog).getByText(
        "Stored encrypted in Traycer's cloud. Computers running Personal receive the value, readable by their tools and agents; sandboxes use it without seeing it.",
      ),
    ).toBeTruthy();
    const addSecretValue =
      within(dialog).getByLabelText<HTMLInputElement>("Secret value");
    await userEvent.type(addSecretValue, "   ");
    expect(within(dialog).getByRole("button", { name: "Add" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      harness.paramsOf("environment.configuration.mcpServers.put"),
    ).toHaveLength(0);
    await userEvent.clear(addSecretValue);
    await submitPersonalPat(dialog, FAKE_TEAM_MCP_PAT);

    await waitFor(() => {
      const requests = harness.paramsOf(
        "environment.configuration.mcpServers.put",
      );
      expect(
        requests.length === 1 && personalPatRequestMatches(requests[0]),
      ).toBe(true);
    });
  });

  it("keeps the typed PAT in the form after a failed put", async () => {
    negotiate(PUT_1_1);
    const routes = handlers({ servers: [], secrets: [], answer: SAVED });
    const harness = mountTeamPage(personalPoolSource(), routes);
    rejectMcpPutResponse();
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const dialog = await openAdd();
    await fillPersonalPatTarget(dialog);
    await submitPersonalPat(dialog, FAKE_TEAM_MCP_PAT);

    await waitFor(() =>
      expect(
        harness.queryClient
          .getMutationCache()
          .findAll({
            mutationKey: environmentMutationKeys.configurationMcpServersPut(),
          })
          .at(-1)?.state.status,
      ).toBe("error"),
    );
    const requests = harness.paramsOf(
      "environment.configuration.mcpServers.put",
    );
    const secretInput =
      within(dialog).getByLabelText<HTMLInputElement>("Secret value");
    expect({
      requestMatches:
        requests.length === 1 && personalPatRequestMatches(requests[0]),
      draftUnchanged: secretInput.value === FAKE_TEAM_MCP_PAT,
    }).toEqual({ requestMatches: true, draftUnchanged: true });
  });
});
