// @vitest-environment jsdom

/** A Linear Connect started from a bot's Channels, over the real return. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_CONNECTED,
  linearService,
  type LinearState,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import {
  EDITABLE,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import {
  EVERYWHERE,
  INSTALLED,
  linearAppNone,
  linearServer,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import {
  WIRE_PHASE_ID,
  mountConnectorReturns,
  wireEnvelope,
} from "./connector-return-runtime-test-support";
import { SELECTED_TOOLS_SERVER_ID } from "./environment-connectors-support";
import {
  INSTALL,
  prepareLinearPage,
} from "./environment-connectors-linear-support";

vi.mock(
  "@/components/task-bots/bot-channels/listening/use-bot-listening",
  () => ({
    useBotListening: () => ({ menu: null, panel: null, everythingIn: [] }),
  }),
);

const NOT_CONNECTED: LinearState = {
  status: "disconnected",
  reason: null,
  wait: null,
  tools: null,
};

function connectLinear({ state }: Server): void {
  state.descriptors = [INSTALLED];
  state.mentions = [EVERYWHERE];
  state.linearApp = linearAppNone();
}

/** What the server says once the person has approved in the browser. */
function approved(state: LinearState) {
  if (state.status !== "connected") return { kind: "awaiting_approval" };
  const tools = {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: new Date(10).toISOString(),
  };
  const { actionSnapshot } = linearService(
    { environmentId: "env-a", tools, install: INSTALL },
    state,
  );
  return { kind: "connected", actionSnapshot, githubLink: null };
}

/** Presses Continue in the Connect view, goes Back, then approves in the
 * browser, which leaves Linear in `end`. */
async function connectAndGoBack(end: LinearState) {
  const user = userEvent.setup();
  const mounted = prepareLinearPage("team", {
    state: NOT_CONNECTED,
    bots: [],
  });
  const { harness, world } = mounted;
  const server = linearServer({ choice: null, services: [], rows: [] });
  const { wire, runtime } = await mountConnectorReturns(harness, {
    environmentPath: mounted.environmentPath,
    attempt: (call, operation) => {
      if (operation !== "redeem") return null;
      world.state = end;
      if (end.status === "connected") connectLinear(server);
      return wireEnvelope(call, approved(end), WIRE_PHASE_ID);
    },
  });
  const visit = vi.fn((provider: string) => {
    expect(provider).toBe("linear");
    return render(mounted.visiting, { wrapper: harness.Wrapper });
  });
  render(
    <HarnessTree
      queryClient={harness.queryClient}
      server={server}
      options={{ ...EDITABLE, onConnect: visit }}
      runnerHost={harness.runnerHost}
    />,
  );
  await user.click(
    await screen.findByRole("button", { name: "Add to Linear" }),
  );
  expect(visit).toHaveBeenCalledTimes(1);
  const press = await screen.findByRole("button", {
    name: "Continue in browser",
  });
  await waitFor(() => expect(press).toHaveProperty("disabled", false));
  await user.click(press);
  await waitFor(() => expect(runtime.opened).toHaveLength(1));
  const [opened] = visit.mock.results;
  if (opened.type !== "return") throw new Error("Missing Linear visit");
  opened.value.unmount();

  const attemptId = wire.prepares()[0]?.attemptId;
  if (typeof attemptId !== "string") throw new Error("no attempt prepared");
  act(() => runtime.receive({ attemptId, receipt: "A".repeat(43) }));
  await waitFor(() =>
    expect(wire.attemptCalls().map(({ operation }) => operation)).toContain(
      "redeem",
    ),
  );
  async function addBot() {
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(opsOf(server, "linear-app.connect")).toEqual([]);
    expect(opsOf(server, "linear-app.change")).toEqual([]);
    await user.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );
    await screen.findByRole("button", { name: "More for Linear" });
    expect(opsOf(server, "linear-app.connect")).toHaveLength(1);
    expect(visit).toHaveBeenCalledTimes(1);
  }
  return { server, harness, addBot };
}

describe("a Linear Connect started from a bot's Channels", () => {
  it("requires Add after Back and service approval", async () => {
    const { addBot } = await connectAndGoBack(LINEAR_CONNECTED);
    await addBot();
  });

  it("requires Add on returning after a Linear admin approves", async () => {
    const { server, harness, addBot } =
      await connectAndGoBack(LINEAR_ADMIN_NEEDED);
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    await screen.findByRole("button", { name: "Add to Linear" });
    connectLinear(server);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await addBot();
  });
});
