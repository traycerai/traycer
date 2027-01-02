import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import {
  TaskEnvironmentContext,
  type TaskHome,
} from "@/components/environments/task-environment-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  requestScopedTask,
  scopedTaskCallSchema,
  type ScopedTaskExchange,
} from "@traycer-clients/shared/host-client/scoped-task";
import {
  BASE,
  createServer,
  endTriggersTest,
  FakeClient,
  SENTRY_ROW,
  startTriggersTest,
  triggerTree,
} from "./bot-triggers-test-support";
import { PAGERDUTY, pagerDutyRow } from "./pagerduty-trigger-test-support";
import { TriggerOverlap } from "../trigger-overlap";

const exchange = vi.hoisted(() => vi.fn<ScopedTaskExchange>());
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useAuthService: () => ({
    scopedTaskRequest: (
      method: string,
      path: string,
      payload: unknown,
      operationId: string,
    ) =>
      requestScopedTask(
        () => "signed-in",
        exchange,
        scopedTaskCallSchema.parse({ method, path, payload }),
        operationId,
      ),
  }),
}));
const previous = useAuthStore.getState();
afterEach(() => {
  cleanup();
  useAuthStore.setState(previous, true);
  exchange.mockReset();
});
const shared = {
  ...SENTRY_ROW,
  installKey: crypto.randomUUID(),
};

function viewerHome(answer: unknown) {
  exchange
    .mockResolvedValueOnce(answer === null ? "" : "scoped.connector.rule@1.0")
    .mockResolvedValue(answer);
  const page = directoryPageSchema.parse(directory);
  const entry = page.authorized[0];
  const home: TaskHome = {
    id: entry.environmentId,
    generation: entry.generation,
    name: entry.name,
    role: "Viewer",
    owner: "Acme",
    ownerId: "team",
    personal: false,
    everyone: true,
    ownerCount: 2,
    isDefault: true,
    capabilities: entry.capabilities,
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: {
      userId: "user-1",
      username: "Meera",
      directory: page,
      scopedMethods: new Map(),
    },
  });
  return home;
}

function show(answer: unknown) {
  const home = viewerHome(answer);
  const client = new QueryClient();
  const settings = new FakeClient(() =>
    Promise.resolve({ kind: "unauthorized" }),
  );
  const tree = (held: boolean, binding: typeof SENTRY_ROW) => (
    <QueryClientProvider client={client}>
      <BotConnectorSettingsClientContext value={settings}>
        <TaskEnvironmentContext
          value={{
            joined: [home],
            byTask: new Map([[SENTRY_ROW.taskId, home]]),
          }}
        >
          <TriggerOverlap binding={binding} enabled={!held} />
        </TaskEnvironmentContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  const result = render(tree(true, shared));
  expect(exchange).not.toHaveBeenCalled();
  result.rerender(tree(false, SENTRY_ROW));
  expect(exchange).not.toHaveBeenCalled();
  result.rerender(tree(false, shared));
  return { hold: () => result.rerender(tree(true, shared)), client };
}
it("names readable environments for this binding and removes the line while permissions refresh", async () => {
  const { hold } = show({ visibleNames: ["Staging"], hiddenCount: 0 });
  const line = await screen.findByText(
    "Also runs in Acme / Staging. Each environment pays for its own run.",
  );
  expect(exchange).toHaveBeenCalledWith("signed-in", {
    method: "scoped.connector.rule",
    path: "/api/connector-bindings/scoped/overlaps",
    payload: { taskId: SENTRY_ROW.taskId, bindingId: SENTRY_ROW.id },
  });
  hold();
  expect(line.isConnected).toBe(false);
});
it("shows only a count when all other environments are private", async () => {
  show({ visibleNames: [], hiddenCount: 1 });
  await screen.findByText("Also runs in 1 other environment");
});

it("does not request overlaps without the negotiated method", async () => {
  const { client } = show(null);
  await waitFor(() =>
    expect(client.getQueryCache().getAll()[0]?.state.status).toBe("error"),
  );
  expect(exchange.mock.calls).toEqual([["signed-in", null]]);
});
it("shows a Viewer the readable names and private count on a saved PagerDuty trigger", async () => {
  startTriggersTest();
  try {
    const home = viewerHome({ visibleNames: ["Staging"], hiddenCount: 2 });
    const binding = {
      ...pagerDutyRow("p1", "all", [
        { kind: "incident.triggered", parameters: {} },
      ]),
      installKey: shared.installKey,
    };
    const server = createServer({ bindings: [binding] });
    render(
      <TaskEnvironmentContext
        value={{ joined: [home], byTask: new Map([[binding.taskId, home]]) }}
      >
        {triggerTree(new QueryClient(), server, {
          ...BASE,
          services: [{ ...PAGERDUTY, installKey: binding.installKey }],
          canEdit: false,
          noRight: true,
          rightUnread: false,
        })}
      </TaskEnvironmentContext>,
    );
    await screen.findByText(
      "Also runs in Acme / Staging and 2 other environments. Each environment pays for its own run.",
    );
    expect(screen.queryByRole("switch")).toBeNull();
  } finally {
    endTriggersTest();
  }
});

it("clears readable names as soon as the signed-in directory is lost", async () => {
  show({ visibleNames: ["Staging"], hiddenCount: 0 });
  const line = await screen.findByText(/Staging/);
  act(() => {
    useAuthStore.setState({ contextMetadata: null });
  });
  expect(line.isConnected).toBe(false);
});

it("leaves the row unchanged when the same rule runs nowhere else", async () => {
  const { client } = show({ visibleNames: [], hiddenCount: 0 });
  await waitFor(() =>
    expect(client.getQueryCache().getAll()[0]?.state.status).toBe("success"),
  );
  expect(screen.queryByText(/Also runs/)).toBeNull();
});
