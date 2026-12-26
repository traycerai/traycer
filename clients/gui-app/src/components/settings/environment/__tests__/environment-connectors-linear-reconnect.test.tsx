// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_APP_REMOVED,
  LINEAR_ASKED_MINE,
  LINEAR_ASKED_THEIRS,
  LINEAR_PERSON_ENDED,
  LINEAR_REVOKED,
  LINEAR_SIGN_IN_REFUSED,
  LINEAR_TEAM_REMOVED,
  type LinearState,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import {
  WIRE_LAUNCH_NONCE,
  mountConnectorReturns,
  type ConnectorReturnWire,
  type ConnectorRuntimeFixture,
} from "./connector-return-runtime-test-support";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  prepareLinearPage,
  rowSays,
  type LinearPage,
  type Viewer,
} from "./environment-connectors-linear-support";
import { SELECTED_TOOLS_SERVER_ID } from "./environment-connectors-support";
import { settled } from "./environment-connectors-plain-row-support";
import { connectorNamed, rowButton } from "./connector-list-test-support";

const AGAIN = "Needs approval again · Acme";
const BOTS_NEED = "Bots need a Linear admin · Acme";
const WAITING = "Waiting for a Linear admin · Acme";

async function mountReconnect(
  viewer: Viewer,
  state: LinearState,
  line: string,
): Promise<Mounted> {
  const mounted = prepareLinearPage(viewer, {
    state,
    bots: [],
    unnamed: { kind: "none", canChange: true },
  });
  const returns = await mountConnectorReturns(mounted.harness, {
    environmentPath: mounted.environmentPath,
  });
  render(mounted.page, { wrapper: mounted.harness.Wrapper });
  await rowSays(line);
  await settled(mounted.harness);
  return {
    ...mounted,
    ...returns,
    start: mounted.harness.cloudRequests.length,
  };
}

interface Mounted extends LinearPage {
  readonly runtime: ConnectorRuntimeFixture;
  readonly wire: ConnectorReturnWire;
  /** How many requests had been sent when the row was drawn. */
  readonly start: number;
}

/** One Connect for `part`, up to the browser opening, and nothing else sent. */
async function expectOneConnect(
  mounted: Mounted,
  part: "tools" | "events",
  adds: boolean,
): Promise<void> {
  const { harness, runtime, wire, environmentPath, start } = mounted;
  await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
  await settled(harness);
  const provider = part === "tools" ? "mcp" : "linear";
  expect(
    authnWritesSince(harness, start).map(
      ({ method, path }) =>
        `${method} ${path.replace(`${environmentPath}/`, "")}`,
    ),
  ).toEqual([
    ...(adds ? ["POST mcp-servers"] : []),
    `POST connector-returns/${provider}/prepare`,
    `POST connector-returns/${provider}/start`,
  ]);
  expect(wire.prepares().map((call) => call.body)).toMatchObject([
    {
      selection: {
        part,
        serverId: part === "tools" ? SELECTED_TOOLS_SERVER_ID : null,
      },
    },
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
}

const ENDED = [
  {
    state: "the person's approval ended",
    linear: LINEAR_PERSON_ENDED,
    part: "events",
  },
  { state: "both parts are off", linear: LINEAR_REVOKED, part: "tools" },
  {
    state: "a sign-in was refused",
    linear: LINEAR_SIGN_IN_REFUSED,
    part: "tools",
  },
  {
    state: "only the app is gone",
    linear: LINEAR_APP_REMOVED,
    part: "events",
  },
] as const;

describe("Reconnect on a Linear row that needs approval again", () => {
  it("reuses the hidden tools snapshot when Linear removed the team's app", async () => {
    const mounted = await mountReconnect("team", LINEAR_TEAM_REMOVED, AGAIN);
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await expectOneConnect(mounted, "events", false);
    expect(mounted.wire.prepares()[0]?.body).toMatchObject({
      selection: {
        actionSnapshot: {
          tools: {
            serverId: SELECTED_TOOLS_SERVER_ID,
            updatedAt: new Date(10).toISOString(),
          },
        },
      },
    });
  });

  it.each(
    (["personal", "team"] as const).flatMap((viewer) =>
      ENDED.map((ended) => ({ ...ended, viewer })),
    ),
  )(
    "$viewer, $state: starts one Connect for $part and asks nothing",
    async ({ viewer, linear, part }) => {
      const mounted = await mountReconnect(viewer, linear, AGAIN);
      const button = rowButton(connectorNamed("Linear"), "Reconnect");
      if (button === undefined) throw new Error("The row has no Reconnect.");

      fireEvent.click(button);

      await expectOneConnect(mounted, part, part === "tools" && !linear.tools);
    },
  );
});

const WAITING_FOR_ADMIN = [
  { state: "an admin is needed", linear: LINEAR_ADMIN_NEEDED, line: BOTS_NEED },
  { state: "my link waits", linear: LINEAR_ASKED_MINE, line: WAITING },
  {
    state: "somebody else's link waits",
    linear: LINEAR_ASKED_THEIRS,
    line: WAITING,
  },
] as const;

describe("Reconnect in a Personal's menu while a Linear admin is needed", () => {
  it.each(
    WAITING_FOR_ADMIN.flatMap((waiting) =>
      [true, false].map((tools) => ({ ...waiting, tools })),
    ),
  )(
    "$state, tools on $tools: starts one Connect",
    async ({ linear, line, tools }) => {
      const mounted = await mountReconnect(
        "personal",
        { ...linear, tools },
        line,
      );
      fireEvent.keyDown(
        screen.getByRole("button", { name: "More for Linear" }),
        { key: "Enter" },
      );

      fireEvent.click(screen.getByRole("menuitem", { name: "Reconnect" }));

      await expectOneConnect(mounted, tools ? "events" : "tools", !tools);
    },
  );
});

// The server answers an ended approval as "disconnected"; a row that still says
// "connected" with that reason must not fall through to the ordinary press.
describe("Reconnect on a connected row whose approval ended", () => {
  it("asks nothing", async () => {
    const mounted = await mountReconnect(
      "personal",
      { ...LINEAR_PERSON_ENDED, status: "connected" },
      AGAIN,
    );
    const button = rowButton(connectorNamed("Linear"), "Reconnect");
    if (button === undefined) throw new Error("The row has no Reconnect.");

    fireEvent.click(button);
    await settled(mounted.harness);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
