import { act, renderHook, waitFor } from "@testing-library/react";
import { focusManager, type QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorStandingRow } from "@traycer/protocol/environment/connector-bot-settings";
import {
  BOT,
  BOT_B,
  endTriggersTest,
  signIn,
  signOut,
  startTriggersTest,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  press,
  RESOLVE,
  retryReadsAtOnce,
  rowFor,
  SET_UP,
  settle,
  StandingClient,
  StandingServer,
  standingWrapper,
} from "@/hooks/bot-triggers/__tests__/standing-test-support";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotStanding,
  type BotStanding,
} from "@/hooks/bot-triggers/use-bot-standing";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";

let server: StandingServer;
let client: StandingClient;
let queryClient: QueryClient;
let wrapper: (props: { readonly children: ReactNode }) => ReactNode;

beforeEach(() => {
  startTriggersTest();
  server = new StandingServer();
  client = new StandingClient(server);
  queryClient = createAppQueryClient();
  wrapper = standingWrapper(queryClient, client);
});

afterEach(() => {
  endTriggersTest();
  queryClient.clear();
  focusManager.setFocused(undefined);
});

function mount() {
  return renderHook(() => useBotStanding(BOT), { wrapper });
}

/** Two users of the hook, both showing the list. */
async function mountTwo() {
  const one = mount().result;
  const other = mount().result;
  await waitFor(() => {
    expect(one.current.status).toBe("ready");
    expect(other.current.status).toBe("ready");
  });
  return { one, other };
}

type Press = "allow" | "askAgain";

const OP_OF = {
  allow: "standing.allow",
  askAgain: "standing.remove",
} as const;

describe("useBotStanding", () => {
  const jira = {
    provider: "jira",
    action: `public:12345:${"a".repeat(64)}`,
  } as const;

  it("keeps the bot shown at the press when a different bot opens before approval", async () => {
    const { result, rerender } = renderHook((bot) => useBotStanding(bot), {
      initialProps: BOT,
      wrapper,
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    const pressed = result.current;
    rerender(BOT_B);
    const sent = vi.spyOn(client, "send");
    await settle(press(() => pressed.allow(jira)));
    expect(sent).toHaveBeenCalledWith(
      {
        op: "standing.allow",
        write: { ...BOT, ...jira },
      },
      expect.anything(),
    );
  });

  it.each([true, false])(
    "checks the exact action after unmount when the server saved it: %s",
    async (taken) => {
      server.rows = [
        rowFor({ ...jira, action: `public:12345:${"b".repeat(64)}` }),
      ];
      const { result, unmount } = mount();
      await waitFor(() => expect(result.current.status).toBe("ready"));
      const pressed = result.current;
      unmount();
      server.fail("standing.allow", { kind: "unavailable" }, taken);
      await expect(pressed.allow(jira)).rejects.toThrow(
        BotConnectorSettingsError,
      );
      await expect(pressed.verify(jira)).resolves.toBe(taken);
      expect(server.sent.map(({ op }) => op)).toEqual([
        "standing.list",
        "standing.allow",
        "standing.list",
      ]);
    },
  );

  it.each<Press>(["allow", "askAgain"])(
    "sends one write when two users press %s at once",
    async (kind) => {
      const { one, other } = await mountTwo();

      const first = press(() => one.current[kind](RESOLVE));
      const second = press(() => other.current[kind](RESOLVE));
      await settle(first, second);

      expect(server.writes()).toEqual([`${OP_OF[kind]} resolve`]);
    },
  );

  it("rejects both joined presses when refused, and the next press sends again", async () => {
    const { one, other } = await mountTwo();
    server.fail("standing.allow", { kind: "forbidden" }, false);

    const first = press(() => one.current.allow(RESOLVE));
    const second = press(() => other.current.allow(RESOLVE));
    await settle(
      expect(first).rejects.toThrow(BotConnectorSettingsError),
      expect(second).rejects.toThrow(BotConnectorSettingsError),
    );
    await settle(press(() => one.current.allow(RESOLVE)));

    expect(server.writes()).toEqual([
      "standing.allow resolve",
      "standing.allow resolve",
    ]);
  });

  it.each<{
    first: Press;
    second: Press;
    before: ConnectorStandingRow[];
    after: ConnectorStandingRow[];
  }>([
    {
      first: "allow",
      second: "askAgain",
      before: [rowFor(RESOLVE)],
      after: [],
    },
    {
      first: "askAgain",
      second: "allow",
      before: [],
      after: [rowFor(RESOLVE)],
    },
  ])(
    "sends $second only once the waiting $first has ended",
    async ({ first, second, before, after }) => {
      server.rows = before;
      const { one, other } = await mountTwo();
      const held = server.hold(OP_OF[first]);

      const earlier = press(() => one.current[first](RESOLVE));
      await settle(held.arrived.promise);
      const later = press(() => other.current[second](RESOLVE));
      // A press on another action, made after, is answered: an unheld write
      // for the second press would be among the requests by then.
      await settle(press(() => one.current.allow(SET_UP)));
      expect(server.writes()).toEqual([
        `${OP_OF[first]} resolve`,
        "standing.allow set_up",
      ]);
      held.gate.resolve();
      await settle(earlier, later);

      expect(server.writes()).toEqual([
        `${OP_OF[first]} resolve`,
        "standing.allow set_up",
        `${OP_OF[second]} resolve`,
      ]);
      const shown = [...after, rowFor(SET_UP)];
      await waitFor(() => {
        expect(one.current.rows).toHaveLength(shown.length);
        expect(one.current.rows).toEqual(expect.arrayContaining(shown));
        expect(other.current.rows).toEqual(one.current.rows);
      });
    },
  );

  it("sends all of Always, Ask again, Always in order and ends allowed", async () => {
    const { one, other } = await mountTwo();
    const held = server.hold("standing.allow");

    const first = press(() => one.current.allow(RESOLVE));
    await settle(held.arrived.promise);
    const second = press(() => other.current.askAgain(RESOLVE));
    const third = press(() => one.current.allow(RESOLVE));
    held.gate.resolve();
    await settle(first, second, third);

    expect(server.writes()).toEqual([
      "standing.allow resolve",
      "standing.remove resolve",
      "standing.allow resolve",
    ]);
    await waitFor(() => {
      expect(one.current.rows).toEqual([rowFor(RESOLVE)]);
    });
  });

  it("sends the waiting opposite write after the first one failed", async () => {
    const { one, other } = await mountTwo();
    server.fail("standing.allow", { kind: "forbidden" }, false);
    const held = server.hold("standing.allow");

    const first = press(() => one.current.allow(RESOLVE));
    await settle(held.arrived.promise);
    const second = press(() => other.current.askAgain(RESOLVE));
    held.gate.resolve();
    await settle(
      expect(first).rejects.toThrow(BotConnectorSettingsError),
      expect(second).resolves.toBeUndefined(),
    );

    expect(server.writes()).toEqual([
      "standing.allow resolve",
      "standing.remove resolve",
    ]);
  });

  it("does not hold a press on one action behind another action's write", async () => {
    const { one, other } = await mountTwo();
    const held = server.hold("standing.allow");

    const first = press(() => one.current.allow(RESOLVE));
    await settle(held.arrived.promise);
    await settle(press(() => other.current.askAgain(SET_UP)));

    expect(server.writes()).toEqual([
      "standing.allow resolve",
      "standing.remove set_up",
    ]);
    held.gate.resolve();
    await settle(first);
  });

  it("sends the waiting write while the page is hidden", async () => {
    const { one, other } = await mountTwo();
    const held = server.hold("standing.allow");

    const first = press(() => one.current.allow(RESOLVE));
    await settle(held.arrived.promise);
    const second = press(() => other.current.askAgain(RESOLVE));
    act(() => {
      focusManager.setFocused(false);
    });
    held.gate.resolve();
    await settle(first, second);

    expect(server.writes()).toEqual([
      "standing.allow resolve",
      "standing.remove resolve",
    ]);
  });

  it("sends the waiting write under the renewed token", async () => {
    const { one, other } = await mountTwo();
    const held = server.hold("standing.allow");

    const first = press(() => one.current.allow(RESOLVE));
    await settle(held.arrived.promise);
    const second = press(() => other.current.askAgain(RESOLVE));
    act(() => {
      client.credential = 1;
      client.notify();
    });
    held.gate.resolve();
    await settle(first, second);

    expect(
      server.sent
        .filter((request) => request.op !== "standing.list")
        .map((request) => request.origin.credential),
    ).toEqual([0, 1]);
  });

  it.each([
    { moved: "signed out", move: () => signOut() },
    { moved: "another person signed in", move: () => signIn("user-2") },
  ])(
    "does not send the waiting write once the person has $moved",
    async ({ move }) => {
      const { one, other } = await mountTwo();
      const held = server.hold("standing.allow");

      const first = press(() => one.current.allow(RESOLVE));
      await settle(held.arrived.promise);
      const second = press(() => other.current.askAgain(RESOLVE));
      const refused = expect(second).rejects.toMatchObject({
        name: "BotConnectorSettingsError",
        failure: { kind: "unauthorized" },
      });
      act(() => {
        move();
        client.notify();
      });
      held.gate.resolve();
      await settle(first, refused);

      expect(server.writes()).toEqual(["standing.allow resolve"]);
    },
  );

  it("keeps a press made during the first read when that read answers late", async () => {
    const read = server.hold("standing.list");
    const { result } = mount();
    await settle(read.arrived.promise);

    await settle(press(() => result.current.allow(RESOLVE)));
    read.gate.resolve();

    await waitFor(() => {
      expect(result.current.rows).toEqual([rowFor(RESOLVE)]);
    });
  });

  it("reads the list again when a write's answer is lost", async () => {
    const { one } = await mountTwo();
    server.fail("standing.allow", { kind: "unavailable" }, true);

    const pressed = press(() => one.current.allow(RESOLVE));
    await settle(expect(pressed).rejects.toThrow(BotConnectorSettingsError));

    await waitFor(() => {
      expect(one.current.rows).toEqual([rowFor(RESOLVE)]);
    });
  });

  it("stays unsupported, while the list is asked again too, where the server has none", async () => {
    server.fail("standing.list", { kind: "not_found" }, false);
    const statuses: BotStanding["status"][] = [];
    const { result, rerender } = renderHook(
      () => {
        const standing = useBotStanding(BOT);
        statuses.push(standing.status);
        return standing;
      },
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.status).toBe("unsupported");
    });
    expect(result.current.rows).toEqual([]);
    expect(result.current.retry).toBeNull();

    server.fail("standing.list", { kind: "not_found" }, false);
    const read = server.hold("standing.list");
    const answeredAt = statuses.length;
    const signedIn = client.signIn();
    if (signedIn === null) throw new Error("expected a sign-in");
    let asked: Promise<void> = Promise.resolve();
    act(() => {
      asked = queryClient.refetchQueries({
        queryKey: botConnectorQueryKeys.standing(
          { client, signIn: signedIn },
          BOT,
        ),
        exact: true,
      });
    });
    await settle(read.arrived.promise);
    rerender();
    read.gate.resolve();
    await settle(asked);

    expect(new Set(statuses.slice(answeredAt))).toEqual(
      new Set(["unsupported"]),
    );
  });

  it("is failed after an outage, and retry reads the list", async () => {
    retryReadsAtOnce(queryClient);
    server.rows = [rowFor(RESOLVE)];
    // The first read and both of its retries.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      server.fail("standing.list", { kind: "unavailable" }, false);
    }
    const { result } = mount();
    await waitFor(() => {
      expect(result.current.status).toBe("failed");
    });
    expect(result.current.rows).toEqual([]);

    act(() => {
      if (result.current.retry === null) throw new Error("expected a retry");
      result.current.retry();
    });

    await waitFor(() => {
      expect(result.current.status).toBe("ready");
    });
    expect(result.current.rows).toEqual([rowFor(RESOLVE)]);
  });

  it("is pending on an action for every user until its write ends", async () => {
    const { one, other } = await mountTwo();
    const held = server.hold("standing.allow");

    const pressed = press(() => one.current.allow(RESOLVE));
    await waitFor(() => {
      expect(one.current.pending(RESOLVE)).toBe(true);
      expect(other.current.pending(RESOLVE)).toBe(true);
    });
    expect(one.current.pending(SET_UP)).toBe(false);
    expect(other.current.pending(SET_UP)).toBe(false);
    held.gate.resolve();
    await settle(pressed);

    await waitFor(() => {
      expect(one.current.pending(RESOLVE)).toBe(false);
      expect(other.current.pending(RESOLVE)).toBe(false);
    });
  });
});
