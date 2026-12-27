import { connectorHandOver } from "./environment-mcp-servers-test-support";
import { createElement } from "react";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { drawnFromNow } from "@/hooks/environment/__tests__/drawn-from-now";
import {
  lineSnapshot,
  openConnectors,
  pressHeld,
  rowSnapshot,
} from "./connector-switch-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { choose, connectorNamed } from "./connector-list-test-support";
import {
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  githubAccount,
  githubRow,
} from "./environment-connectors-support";
import {
  accountItem,
  json,
} from "./environment-connectors-github-test-support";
import {
  CUSTOM_NAME,
  answerWith,
  holdNext,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  buttonIn,
  moreOf,
  pastedTokenServer,
} from "./environment-connectors-plain-row-fixtures";

const markDraws = vi.hoisted(() => new Map<string, number>());

vi.mock("@/components/settings/environment/connector-mark", async (orig) => {
  const actual =
    await orig<
      typeof import("@/components/settings/environment/connector-mark")
    >();
  return {
    ...actual,
    ConnectorListMark: (
      props: Parameters<typeof actual.ConnectorListMark>[0],
    ) => {
      markDraws.set(props.name, (markDraws.get(props.name) ?? 0) + 1);
      return createElement(actual.ConnectorListMark, props);
    },
  };
});

const ITEMS_PATH = "/api/v3/environments/env-a/items/mcp_server";
const SERVERS_READ = `GET ${MCP_SERVERS_PATH}`;
const CUSTOM_URL = "https://tools.example.com/mcp";
const NEIGHBOUR_ID = "44444444-4444-4444-8444-444444444444";
const NEIGHBOUR_NAME = "neighbour-tools";
const NEIGHBOUR_URL = "https://neighbour.example.com/mcp";
const LEGACY_GITHUB_ID = "77777777-7777-4777-8777-777777777777";
const LEGACY_GITHUB_NAME = "Legacy GitHub";
const LEGACY_GITHUB_URL = "https://api.githubcopilot.com/mcp/";

function mountHandAddedWorld(initialEnabled: boolean) {
  let enabled = initialEnabled;
  const makeCustom = (): EnvironmentMcpServerDeclaration =>
    serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      CUSTOM_NAME,
      CUSTOM_URL,
      enabled
        ? { key: CUSTOM_NAME, revision: 1, toolToggles: {}, offFor: [] }
        : null,
    );
  const neighbour = serverDeclaration(
    NEIGHBOUR_ID,
    NEIGHBOUR_NAME,
    NEIGHBOUR_URL,
    { key: NEIGHBOUR_NAME, revision: 1, toolToggles: {}, offFor: [] },
  );
  const harness = mountEnvPage({
    servers: () => [makeCustom(), neighbour],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: [pastedTokenServer(makeCustom()), pastedTokenServer(neighbour)],
    }),
    services: () => ({ connectors: [] }),
  });
  harness.cloudResponses.set(
    `PATCH ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`,
    () => json(200, { server: pastedTokenServer(makeCustom()) }),
  );
  harness.cloudResponses.set(`DELETE ${ITEMS_PATH}`, () => {
    enabled = false;
    return { status: 204, text: "" };
  });
  harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () => {
    enabled = true;
    return json(200, { item: null, replayed: false, revision: 1 });
  });
  return harness;
}

function mountLegacyGithubWorld() {
  let enabled = false;
  const makeLegacy = (): EnvironmentMcpServerDeclaration =>
    serverDeclaration(
      LEGACY_GITHUB_ID,
      LEGACY_GITHUB_NAME,
      LEGACY_GITHUB_URL,
      enabled
        ? {
            key: "Legacy-GitHub",
            revision: 1,
            toolToggles: {},
            offFor: [],
          }
        : null,
    );
  const harness = mountEnvPage({
    servers: () => [makeLegacy()],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [pastedTokenServer(makeLegacy())] }),
    services: () => ({ connectors: [githubRow([githubAccount(1, {})], true)] }),
  });
  harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () => {
    enabled = true;
    return json(200, { item: null, replayed: false, revision: 1 });
  });
  return harness;
}

function puts(harness: TeamPageHarness) {
  return harness.cloudRequests.filter((request) => request.method === "PUT");
}

/** Opens the row's "⋯" and gives its item. */
function menuItem(name: string, action: string): HTMLElement {
  fireEvent.keyDown(moreOf(name), { key: "Enter" });
  return screen.getByRole("menuitem", { name: action });
}

describe("connector switch immediate display and redraw isolation", () => {
  beforeEach(() => {
    markDraws.clear();
  });

  it("keeps On until the computer and the list answer, and draws a sibling row once for each press", async () => {
    const harness = mountHandAddedWorld(true);
    await openConnectors(harness, () => connectorNamed(CUSTOM_NAME));

    // The harness writes the account's teams again with every list answer,
    // which redraws the page. The app writes them only when they changed.
    const environments = await harness.auth.listEnvironments();
    harness.auth.listEnvironments = () => Promise.resolve(environments);
    await settled(harness);

    const neighbourBefore = markDraws.get(NEIGHBOUR_NAME) ?? 0;
    const drawn = drawnFromNow(() => rowSnapshot(CUSTOM_NAME));
    const write = holdNext(harness, `DELETE ${ITEMS_PATH}`);

    choose(connectorNamed(CUSTOM_NAME), "Turn off");
    await write.asked();

    // The menu spins on the current standing.
    expect(rowSnapshot(CUSTOM_NAME)).toBe("tools.example.com|no-btn|held/spin");
    expect(markDraws.get(NEIGHBOUR_NAME)).toBe(neighbourBefore);

    // The rereads the write starts draw no other row until the list answers.
    const applied = Promise.withResolvers<void>();
    connectorHandOver.mockReturnValueOnce(applied.promise);
    const reread = holdNext(harness, SERVERS_READ);
    write.release(null);
    await waitFor(() =>
      expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
    );
    expect(rowSnapshot(CUSTOM_NAME)).toBe("tools.example.com|no-btn|held/spin");
    applied.resolve();
    await reread.asked();
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
    expect(markDraws.get(NEIGHBOUR_NAME)).toBe(neighbourBefore);

    // Once the list answers, the switch unlocks on Off and the sibling draws once.
    reread.release(null);
    await waitFor(() =>
      expect(rowSnapshot(CUSTOM_NAME)).toBe(
        "Off · tools.example.com|btn-enabled|free/idle",
      ),
    );
    await settled(harness);
    expect(markDraws.get(NEIGHBOUR_NAME)).toBe(neighbourBefore + 1);
    expect(drawn).toEqual([
      "tools.example.com|no-btn|free/idle",
      "tools.example.com|no-btn|held/spin",
      "Off · tools.example.com|btn-enabled|free/idle",
    ]);

    // Five more presses, on and off: one draw of the other row for each.
    const off = "Off · tools.example.com|btn-enabled|free/idle";
    const on = "tools.example.com|no-btn|free/idle";
    for (let presses = 2; presses <= 6; presses += 1) {
      const turnsOn = presses % 2 === 0;
      choose(connectorNamed(CUSTOM_NAME), turnsOn ? "Turn on" : "Turn off");
      await waitFor(() =>
        expect(rowSnapshot(CUSTOM_NAME)).toBe(turnsOn ? on : off),
      );
      await settled(harness);
      expect(markDraws.get(NEIGHBOUR_NAME)).toBe(neighbourBefore + presses);
    }
  });

  it.each([
    { via: "the Turn on button", action: `Turn on ${CUSTOM_NAME}` },
    { via: "the row menu", action: "Turn on" },
  ])(
    "shows on at once when pressing Turn on via $via, never flashes Off, and keeps focus on the menu",
    async ({ action }) => {
      const harness = mountHandAddedWorld(false);
      await openConnectors(harness, () =>
        buttonIn(CUSTOM_NAME, `Turn on ${CUSTOM_NAME}`),
      );

      const drawn = drawnFromNow(() => rowSnapshot(CUSTOM_NAME));
      const write = holdNext(harness, `PUT ${ITEMS_PATH}`);

      choose(connectorNamed(CUSTOM_NAME), action);
      await write.asked();

      expect(rowSnapshot(CUSTOM_NAME)).toBe(
        "tools.example.com|no-btn|held/spin",
      );
      expect(document.activeElement).toBe(moreOf(CUSTOM_NAME));

      const reread = holdNext(harness, SERVERS_READ);
      write.release(null);
      await reread.asked();
      expect(rowSnapshot(CUSTOM_NAME)).toBe(
        "tools.example.com|no-btn|held/spin",
      );

      reread.release(null);
      await waitFor(() =>
        expect(rowSnapshot(CUSTOM_NAME)).toBe(
          "tools.example.com|no-btn|free/idle",
        ),
      );
      await settled(harness);
      expect(document.activeElement).toBe(moreOf(CUSTOM_NAME));
      expect(drawn).toEqual([
        "Off · tools.example.com|btn-enabled|free/idle",
        "tools.example.com|no-btn|held/spin",
        "tools.example.com|no-btn|free/idle",
      ]);
    },
  );

  it("snaps back right away on refusal, shows the refusal line, and unlocks once the reread lands", async () => {
    const harness = mountHandAddedWorld(false);
    const held = Promise.withResolvers<void>();
    let asked = false;
    harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, async () => {
      asked = true;
      await held.promise;
      return json(409, { code: "name_taken" });
    });
    await openConnectors(harness, () =>
      buttonIn(CUSTOM_NAME, `Turn on ${CUSTOM_NAME}`),
    );

    const drawn = drawnFromNow(() => rowSnapshot(CUSTOM_NAME));
    choose(connectorNamed(CUSTOM_NAME), `Turn on ${CUSTOM_NAME}`);
    await waitFor(() => expect(asked).toBe(true));
    expect(rowSnapshot(CUSTOM_NAME)).toBe("tools.example.com|no-btn|held/spin");

    const reread = holdNext(harness, SERVERS_READ);
    held.resolve();
    await reread.asked();

    // Snapped back to Off right away, still held until the reread lands.
    expect(rowSnapshot(CUSTOM_NAME)).toBe(
      "Off · tools.example.com|btn-disabled|held/spin",
    );
    expect(
      screen.getByText(/already has a server named my-tools/u),
    ).toBeTruthy();

    reread.release(null);
    await waitFor(() =>
      expect(rowSnapshot(CUSTOM_NAME)).toBe(
        "Off · tools.example.com|btn-enabled|free/idle",
      ),
    );
    await settled(harness);
    expect(drawn).toEqual([
      "Off · tools.example.com|btn-enabled|free/idle",
      "tools.example.com|no-btn|held/spin",
      "Off · tools.example.com|btn-disabled|held/spin",
      "Off · tools.example.com|btn-enabled|free/idle",
    ]);
  });

  it("snaps back and toasts on a failed switch write, and shows the page error when the reread fails", async () => {
    const harness = mountHandAddedWorld(false);
    const usualPut = harness.cloudResponses.get(`PUT ${ITEMS_PATH}`);
    if (usualPut === undefined) throw new Error("PUT route missing.");
    const failed = Promise.withResolvers<void>();
    let failedAsked = false;
    harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, async () => {
      failedAsked = true;
      await failed.promise;
      throw new TypeError("network down");
    });
    await openConnectors(harness, () =>
      buttonIn(CUSTOM_NAME, `Turn on ${CUSTOM_NAME}`),
    );

    // Failed write: snaps back immediately, toasts, rereads, unlocks.
    choose(connectorNamed(CUSTOM_NAME), `Turn on ${CUSTOM_NAME}`);
    await waitFor(() => expect(failedAsked).toBe(true));
    expect(rowSnapshot(CUSTOM_NAME)).toBe("tools.example.com|no-btn|held/spin");
    failed.resolve();
    await waitFor(() =>
      expect(rowSnapshot(CUSTOM_NAME)).toBe(
        "Off · tools.example.com|btn-enabled|free/idle",
      ),
    );
    expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);
    await settled(harness);

    // Saved write whose list reread fails: falls back to the page error cleanly.
    harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, usualPut);
    const savedWrite = holdNext(harness, `PUT ${ITEMS_PATH}`);
    choose(connectorNamed(CUSTOM_NAME), `Turn on ${CUSTOM_NAME}`);
    await savedWrite.asked();
    const failedList = holdNext(harness, SERVERS_READ);
    savedWrite.release(null);
    await failedList.asked();
    failedList.release(json(500, {}));
    expect(
      await screen.findByText(/Couldn't read Acme's connectors/u),
    ).toBeTruthy();
    await settled(harness);
  });

  it.each([
    { via: "the Turn on button", action: `Turn on ${CUSTOM_NAME}` },
    { via: "the row menu", action: "Turn on" },
  ])(
    "sends one write for a second press of $via while the first is out",
    async ({ action }) => {
      const harness = mountHandAddedWorld(false);
      await openConnectors(harness, () =>
        buttonIn(CUSTOM_NAME, `Turn on ${CUSTOM_NAME}`),
      );
      const write = holdNext(harness, `PUT ${ITEMS_PATH}`);
      const control =
        action === "Turn on"
          ? menuItem(CUSTOM_NAME, action)
          : buttonIn(CUSTOM_NAME, action);

      // Both land before the page can draw the first.
      act(() => {
        control.click();
        control.click();
      });
      await write.asked();
      fireEvent.click(moreOf(CUSTOM_NAME));
      expect(screen.queryByRole("menuitem", { name: "Turn off" })).toBeNull();

      write.release(null);
      await settled(harness);
      expect(puts(harness)).toHaveLength(1);
    },
  );

  it("is not held by a slow read of the account's environments", async () => {
    const harness = mountHandAddedWorld(false);
    await openConnectors(harness, () =>
      buttonIn(CUSTOM_NAME, `Turn on ${CUSTOM_NAME}`),
    );
    let asked = 0;
    harness.auth.listEnvironments = () => {
      asked += 1;
      return new Promise(() => undefined);
    };

    const write = await pressHeld(
      harness,
      `PUT ${ITEMS_PATH}`,
      CUSTOM_NAME,
      `Turn on ${CUSTOM_NAME}`,
    );
    act(() => {
      void harness.queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.includes("environment.list"),
      });
    });
    await waitFor(() => expect(asked).toBeGreaterThan(0));
    write.release(null);

    await waitFor(() =>
      expect(rowSnapshot(CUSTOM_NAME)).toBe(
        "tools.example.com|no-btn|free/idle",
      ),
    );
    expect(harness.queryClient.isFetching()).toBeGreaterThan(0);
  });

  it("puts a press that was never sent back, frees the row and asks for no list", async () => {
    // The shared stand-in has no `dismiss`, which this failure's notice keeps.
    Object.assign(toast, { dismiss: vi.fn() });
    const harness = mountHandAddedWorld(false);
    await openConnectors(harness, () =>
      buttonIn(CUSTOM_NAME, `Turn on ${CUSTOM_NAME}`),
    );
    const listReads = () =>
      harness.cloudRequests.filter(
        (request) =>
          request.method === "GET" &&
          new URL(request.url).pathname.endsWith(MCP_SERVERS_PATH),
      ).length;
    const before = listReads();
    const usual = harness.auth.environmentCloud.bind(harness.auth);

    // The sign-in this one press takes has ended before its write can run.
    harness.auth.environmentCloud = () => ({
      ...usual(),
      onOriginSignIn: () => false,
    });
    choose(connectorNamed(CUSTOM_NAME), `Turn on ${CUSTOM_NAME}`);
    harness.auth.environmentCloud = usual;

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await settled(harness);
    expect(rowSnapshot(CUSTOM_NAME)).toBe(
      "Off · tools.example.com|btn-enabled|free/idle",
    );
    expect(puts(harness)).toHaveLength(0);
    expect(listReads()).toBe(before);
  });

  it("clears an earlier press's refusal line when a switch is saved", async () => {
    const harness = mountHandAddedWorld(false);
    await openConnectors(harness, () =>
      buttonIn(CUSTOM_NAME, `Turn on ${CUSTOM_NAME}`),
    );
    const restore = answerWith(
      harness,
      `PUT ${ITEMS_PATH}`,
      json(409, { code: "name_taken" }),
    );
    choose(connectorNamed(CUSTOM_NAME), `Turn on ${CUSTOM_NAME}`);
    await screen.findByText(/already has a server named my-tools/u);
    await settled(harness);
    restore();

    await press(CUSTOM_NAME, `Turn on ${CUSTOM_NAME}`);
    await settled(harness);

    await waitFor(() =>
      expect(
        screen.queryByText(/already has a server named my-tools/u),
      ).toBeNull(),
    );
  });

  it("hides Turn on at once on a legacy GitHub line, moves focus to the menu, and never flashes Off", async () => {
    const harness = mountLegacyGithubWorld();
    const line = await openConnectors(harness, () =>
      accountItem(connectorNamed("GitHub"), LEGACY_GITHUB_NAME),
    );

    const drawn = drawnFromNow(() => lineSnapshot(line, LEGACY_GITHUB_NAME));
    const write = holdNext(harness, `PUT ${ITEMS_PATH}`);
    const turnOn = within(line).getByRole("button", {
      name: `Turn on ${LEGACY_GITHUB_NAME}`,
    });

    fireEvent.click(turnOn);
    await write.asked();

    const more = within(line).getByRole("button", {
      name: `More for ${LEGACY_GITHUB_NAME}`,
    });
    expect(lineSnapshot(line, LEGACY_GITHUB_NAME)).toBe("on|no-btn|held/spin");
    expect(document.activeElement).toBe(more);

    const reread = holdNext(harness, SERVERS_READ);
    write.release(null);
    await reread.asked();
    expect(lineSnapshot(line, LEGACY_GITHUB_NAME)).toBe("on|no-btn|held/spin");

    reread.release(null);
    await waitFor(() =>
      expect(lineSnapshot(line, LEGACY_GITHUB_NAME)).toBe(
        "on|no-btn|free/idle",
      ),
    );
    await settled(harness);
    expect(document.activeElement).toBe(more);
    expect(drawn).toEqual([
      "off|btn-enabled|free/idle",
      "on|no-btn|held/spin",
      "on|no-btn|free/idle",
    ]);
  });
});
