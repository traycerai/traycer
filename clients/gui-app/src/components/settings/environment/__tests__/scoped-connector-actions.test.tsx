import { use } from "react";
import { ConfigurationSourceContext } from "../configuration-source";
import { ConnectorScope } from "../scoped-connector-context";
import { itemVisit, useItemContext } from "../scoped-items";
import {
  EnvironmentCloudError,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ConnectorUsageRead } from "@/hooks/bot-connectors/use-connector-usage-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ConnectorInventory } from "@traycer/protocol/environment/environment-settings";
import {
  connectorRetireSchema,
  connectorScopeChangeSchema,
} from "@traycer/protocol/environment/settings-codecs";
import { scopedSession, HOME_ID } from "./scoped-session";
import {
  AvailableConnector,
  Connector,
  ScopedConnectors,
} from "../scoped-connectors";

vi.mock("@/hooks/environment/use-environment-cloud", async (original) => ({
  ...(await original<
    typeof import("@/hooks/environment/use-environment-cloud")
  >()),
  useEnvironmentCloud: vi.fn(),
}));

const revalidate = vi.hoisted(() => vi.fn<() => Promise<void>>());
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    auth: { revalidateEnvironmentDirectory: revalidate },
  }),
}));

const previousAuth = useAuthStore.getState();
afterEach(() => {
  cleanup();
  revalidate.mockReset();
  useAuthStore.setState(previousAuth, true);
});

type RowState =
  | "viewer"
  | "localEditor"
  | "shared"
  | "excluded"
  | "locked"
  | "broadLocked"
  | "fixed"
  | "lost"
  | "refused";

function setup(state: RowState) {
  let first = true;
  const { ctx, requests, cloud } = scopedSession(
    state === "viewer"
      ? ["read", "readSettings"]
      : [
          "read",
          "readSettings",
          "changeSettings",
          "shareFrom",
          "shareInto",
          ...(state === "localEditor"
            ? []
            : ["shareWithFuture", "retireEverywhere"]),
          "disconnectHere",
        ],
    [
      "scoped.connector.inventory",
      "scoped.connector.changeScope",
      "scoped.connector.retire",
      "scoped.operation.status",
    ],
    (request) => {
      if (request.method === "GET") return inventory;
      if (state === "refused")
        throw new EnvironmentCloudError("invalid", SETTINGS_REFUSED_MESSAGE);
      if (state === "lost" && first) {
        first = false;
        return {};
      }
      if (request.url.endsWith("/operations/status"))
        return {
          kind: "applied",
          receiptId: "received",
          effectIds: [],
          operationId: connectorScopeChangeSchema.parse(requests[0].body)
            .operationId,
        };
      return { ...inventory, environmentId: null, installations: [] };
    },
  );
  if (state === "viewer") ctx.home = { ...ctx.home, role: "Viewer" };
  const home = {
    environmentId: HOME_ID,
    name: ctx.home.name,
    capabilities: ctx.home.capabilities,
  };
  const other = {
    environmentId: "env_00000000000000000000000002",
    name: "Finance",
    capabilities:
      state === "locked" || state === "broadLocked"
        ? []
        : ctx.home.capabilities,
  };
  ctx.homes.push({
    ...ctx.home,
    name: other.name,
    id: other.environmentId,
    capabilities: other.capabilities,
    isDefault: false,
  });
  const usedIn = [home, other].filter((place) => {
    if (state === "excluded") return place !== home;
    if (state === "refused") return place === home;
    return true;
  });
  const inventory: ConnectorInventory = {
    owner: ctx.owner.owner,
    directoryRevision: ctx.target.directoryRevision,
    environmentId: HOME_ID,
    capabilities: ctx.owner.capabilities,
    destinations: [home, other],
    installations: [
      {
        installationId: "slack",
        provider: "slack",
        name: "Slack",
        accountLabel: "Acme",
        scope:
          state === "fixed" || state === "refused" || state === "locked"
            ? "fixed"
            : "includingFuture",
        originEnvironmentId: HOME_ID,
        scopeGeneration: "3",
        installationGeneration: "7",
        available: state !== "excluded",
        usedIn,
        excluded: state === "excluded" ? [home] : [],
        capabilities: ctx.home.capabilities,
      },
    ],
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return { ctx, requests, client, inventory, cloud };
}

function show(state: RowState, usage: ConnectorUsageRead) {
  const { ctx, requests, client, inventory } = setup(state);
  const props = { ctx, inventory, row: inventory.installations[0] };
  render(
    <QueryClientProvider client={client}>
      {state === "excluded" ? (
        <AvailableConnector {...props} />
      ) : (
        <Connector {...props} heading={false} usage={usage} />
      )}
    </QueryClientProvider>,
  );
  return { ctx, requests, client };
}

it.each([
  ["shared", "exclude"],
  ["excluded", "restore"],
] as const)(
  "preserves future sharing on %s local changes",
  async (state, kind) => {
    const { ctx, requests, client } = show(state, undefined);
    const button = screen.getByRole("button", {
      name: state === "shared" ? "Remove here" : "Connect",
    });
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0].url).pathname).toBe(
      "/api/v3/teams/team/connectors/change-scope",
    );
    expect(connectorScopeChangeSchema.parse(requests[0].body)).toMatchObject({
      kind,
      scopeGeneration: "3",
      installationGeneration: "7",
      target: ctx.target,
    });
  },
);

it("allows removal here but blocks retirement when another recipient is locked", () => {
  const { requests } = show("locked", undefined);
  const retire = screen.getByRole("button", { name: "Disconnect everywhere" });
  expect(retire.hasAttribute("disabled")).toBe(true);
  expect(
    screen
      .getByRole("button", { name: "Remove here" })
      .hasAttribute("disabled"),
  ).toBe(false);
  fireEvent.click(retire);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(requests).toHaveLength(0);
});

it("confirms retirement separately from removal here", async () => {
  const { requests, client } = show("shared", undefined);
  fireEvent.click(
    screen.getByRole("button", { name: "Disconnect everywhere" }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("Finance");
  expect(requests).toHaveLength(0);
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Disconnect everywhere" }),
  );
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(requests).toHaveLength(1);
  expect(new URL(requests[0].url).pathname).toBe(
    "/api/v3/teams/team/connectors/retire",
  );
  expect(connectorRetireSchema.parse(requests[0].body)).toMatchObject({
    installationId: "slack",
    scopeGeneration: "3",
    installationGeneration: "7",
  });
});

it("sends only the visible recipient delta when narrowing a fixed selection", async () => {
  const { requests, client } = show("fixed", undefined);
  fireEvent.click(screen.getByRole("button", { name: /Who gets it/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Finance" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(requests).toHaveLength(1);
  expect(connectorScopeChangeSchema.parse(requests[0].body)).toMatchObject({
    kind: "fixed",
    add: [],
    remove: ["env_00000000000000000000000002"],
  });
});

it.each([
  ["slack", true],
  ["unrelated", false],
] as const)(
  "limits the disconnect impact of %s to the right installation and visible places",
  async (installKey, matches) => {
    show("shared", {
      environmentId: HOME_ID,
      installs: [
        {
          provider: "slack",
          installKey,
          complete: true,
          total: 1,
          bots: [
            {
              taskId: "task",
              botChatId: "chat",
              botOwnerKey: "owner",
              title: "Build bot",
            },
          ],
          affectedBots: {
            visible: [
              {
                environmentId: "env_00000000000000000000000002",
                names: ["Budget bot"],
              },
              { environmentId: "unknown", names: ["Private bot"] },
            ],
            hiddenCount: 2,
          },
        },
      ],
    });
    expect(screen.queryByText("Build bot stops listening here.") !== null).toBe(
      matches,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Disconnect everywhere" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByText("Finance · Budget bot") !== null).toBe(
      matches,
    );
    expect(within(dialog).queryByText("2 more bots") !== null).toBe(matches);
    expect(dialog.textContent).not.toContain("Private bot");
  },
);

it("asks the service to remove only here even for a single visible fixed destination", async () => {
  const { requests, client, ctx } = show("refused", undefined);
  fireEvent.click(screen.getByRole("button", { name: "Remove here" }));
  await screen.findByRole("alert");
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(requests).toHaveLength(1);
  expect(requests[0].url).toMatch(/\/change-scope$/);
  expect(requests[0].body).toMatchObject({
    kind: "exclude",
    target: ctx.target,
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("checks a lost write and replays the same operation, fingerprint and scope", async () => {
  const { requests, client } = show("lost", undefined);
  const button = screen.getByRole("button", { name: "Remove here" });
  fireEvent.click(button);
  await screen.findByRole("alert");
  await waitFor(() => expect(client.isMutating()).toBe(0));
  fireEvent.click(button);
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(requests).toHaveLength(3);
  const { actor, operationId, fingerprint } = connectorScopeChangeSchema.parse(
    requests[0].body,
  );
  expect(requests[1].url).toMatch(/\/operations\/status$/);
  expect(requests[1].body).toEqual({ actor, operationId, fingerprint });
  expect(requests[2].url).toBe(requests[0].url);
  expect(requests[2].body).toEqual(requests[0].body);
  expect(screen.queryByRole("alert")).toBeNull();
});

function ViewerInventory() {
  const scope = use(ConnectorScope);
  if (!scope) throw new Error("missing inventory");
  const { ctx, inventory } = scope;
  return (
    <Connector
      ctx={ctx}
      inventory={inventory}
      row={inventory.installations[0]}
      heading
      usage={undefined}
    />
  );
}

function ViewerPage() {
  const ctx = useItemContext();
  if (!ctx || ctx === "blocked") throw new Error("missing directory");
  return (
    <ScopedConnectors key={itemVisit(ctx)} ctx={ctx}>
      <ViewerInventory />
    </ScopedConnectors>
  );
}

it.each(["newer directory", "refusal"] as const)(
  "loads the Viewer list with current rights after a %s",
  async (first) => {
    const { ctx, inventory, cloud, client } = setup("viewer");
    const directoryRevision =
      first === "refusal" ? ctx.target.directoryRevision : "5";
    const transport = cloud.transport;
    const read = vi.spyOn(cloud, "transport").mockImplementation((request) => {
      if (
        first === "refusal" &&
        useAuthStore.getState().contextMetadata === ctx.identity
      )
        return Promise.resolve({ status: 403, text: null });
      return transport(request);
    });
    inventory.directoryRevision = directoryRevision;
    useAuthStore.setState({
      shareableTeams: [{ teamId: "team", slug: "acme", avatarUrl: null }],
    });
    revalidate.mockImplementation(() => {
      const { directory } = ctx.identity;
      useAuthStore.setState({
        contextMetadata: {
          ...ctx.identity,
          directory: {
            ...directory,
            authorized: directory.authorized.map((row) => ({
              ...row,
              directoryRevision,
            })),
            owners: directory.owners.map((row) => ({
              ...row,
              directoryRevision,
            })),
          },
        },
      });
      return Promise.resolve();
    });
    render(
      <QueryClientProvider client={client}>
        <ConfigurationSourceContext
          value={{
            kind: "pool",
            configuration: "team",
            environmentId: HOME_ID,
            roomId: null,
            providerHandle: null,
            effectiveRole: "viewer",
            transportReadOnly: true,
          }}
        >
          <ViewerPage />
        </ConfigurationSourceContext>
      </QueryClientProvider>,
    );
    if (first === "refusal") {
      const retry = await screen.findByRole("button", { name: "Retry" });
      expect(screen.queryByText("Slack")).toBeNull();
      fireEvent.click(retry);
    }
    await screen.findByText("Slack");
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(read.mock.calls.map(([request]) => request.method)).toEqual([
      "GET",
      "GET",
    ]);
    expect(
      screen.queryByRole("button", {
        name: /Remove here|Disconnect everywhere|Who gets it/,
      }),
    ).toBeNull();
  },
);

it("withholds the page after a wrong-environment inventory and retries the selected team's filtered read", async () => {
  let mismatched = true;
  const { ctx, requests } = scopedSession(
    ["read", "readSettings"],
    ["scoped.connector.inventory"],
    () => ({
      environmentId: mismatched ? "env_00000000000000000000000002" : HOME_ID,
      owner: ctx.owner.owner,
      directoryRevision: ctx.target.directoryRevision,
      capabilities: ctx.owner.capabilities,
      destinations: [],
      installations: [],
    }),
  );
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <ScopedConnectors ctx={ctx}>
        <div>Released catalogue</div>
      </ScopedConnectors>
    </QueryClientProvider>,
  );
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByText("Released catalogue")).toBeNull();
  mismatched = false;
  fireEvent.click(retry);
  await screen.findByText("Released catalogue");
  expect(requests.map((request) => [request.method, request.url])).toEqual(
    Array(2).fill([
      "GET",
      "https://example.invalid/api/v3/teams/team/connectors?environmentId=" +
        HOME_ID,
    ]),
  );
});

it("can retire a team-wide connection and narrow it to editable places without local rights on Finance", async () => {
  const { client, requests } = show("broadLocked", undefined);
  const retire = screen.getByRole("button", { name: "Disconnect everywhere" });
  fireEvent.click(retire);
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: /Who gets it/ }));
  fireEvent.click(screen.getByRole("radio", { name: "Environments I choose" }));
  const finance = screen.getByRole("checkbox", { name: "Finance" });
  expect(finance.hasAttribute("disabled")).toBe(true);
  expect(finance.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(requests).toHaveLength(1);
  expect(connectorScopeChangeSchema.parse(requests[0].body)).toMatchObject({
    kind: "fixed",
    add: [],
    remove: ["env_00000000000000000000000002"],
  });
});

it("keeps both destructive actions out of the Viewer row", () => {
  show("viewer", undefined);
  expect(
    screen.getByText("Bots listen only where you set them up."),
  ).toBeDefined();
  expect(screen.queryByRole("button", { name: "Remove here" })).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Disconnect everywhere" }),
  ).toBeNull();
});

it.each(["localEditor", "shared"] as const)(
  "shows saved sharing and listening scope before any picker opens for %s",
  (state) => {
    show(state, undefined);
    expect(screen.getByText("Available to every bot")).toBeDefined();
    expect(
      screen.getByText("Bots listen only where you set them up."),
    ).toBeDefined();
    if (state === "localEditor")
      expect(screen.queryByRole("button", { name: /Who gets it/ })).toBeNull();
  },
);

it("keeps the released catalogue when a directory omits connector inventory", () => {
  const { ctx, requests } = scopedSession(
    ["read", "readSettings", "shareInto", "shareFrom"],
    ["scoped.directory.list"],
    () => {
      throw new Error("Unexpected inventory read");
    },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ScopedConnectors ctx={ctx}>
        <div>Released catalogue</div>
      </ScopedConnectors>
    </QueryClientProvider>,
  );
  expect(screen.getByText("Released catalogue")).toBeDefined();
  expect(requests).toHaveLength(0);
});
