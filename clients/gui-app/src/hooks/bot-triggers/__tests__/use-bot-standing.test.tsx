import { act, renderHook, waitFor } from "@testing-library/react";
import {
  focusManager,
  QueryClientProvider,
  type QueryClient,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  ConnectorStandingAction,
  ConnectorStandingRow,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  BOT,
  deferred,
  endTriggersTest,
  FakeClient,
  signIn,
  signOut,
  startTriggersTest,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { BotConnectorSettingsError } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotStanding,
  type BotStanding,
} from "@/hooks/bot-triggers/use-bot-standing";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";

const RESOLVE: ConnectorStandingAction = {
  provider: "sentry",
  action: "resolve",
};
const SET_UP: ConnectorStandingAction = {
  provider: "sentry",
  action: "set_up",
};

function rowFor({
  provider,
  action,
}: ConnectorStandingAction): ConnectorStandingRow {
  return {
    provider,
    action,
    label: `${action} in ${provider}`,
    allowedBy: "Priya Shah",
  };
}

type StandingOp = "standing.list" | "standing.allow" | "standing.remove";

interface Sent {
  readonly op: StandingOp;
  readonly action: string | null;
  readonly origin: BotConnectorSignIn;
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve: () => void;
}

interface Held {
  readonly op: StandingOp;
  readonly arrived: Deferred;
  readonly gate: Deferred;
}

interface Planned {
  readonly op: StandingOp;
  readonly failure: BotConnectorSettingsFailure;
  /** Whether the server did the write before the answer went wrong. */
  readonly taken: boolean;
}

/**
 * The server's list. An answer is fixed when its request arrives, so a held
 * one is as old as its request.
 */
class StandingServer {
  rows: ConnectorStandingRow[] = [];
  readonly sent: Sent[] = [];
  readonly #held: Held[] = [];
  readonly #planned: Planned[] = [];

  writes(): string[] {
    return this.sent
      .filter((request) => request.op !== "standing.list")
      .map((request) => `${request.op} ${request.action}`);
  }

  /** Holds the answer to the next `op` request until `gate` is resolved. */
  hold(op: StandingOp): Held {
    const held = { op, arrived: deferred(), gate: deferred() };
    this.#held.push(held);
    return held;
  }

  fail(
    op: StandingOp,
    failure: BotConnectorSettingsFailure,
    taken: boolean,
  ): void {
    this.#planned.push({ op, failure, taken });
  }

  async answer(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    const planned = take(this.#planned, request.op);
    const held = take(this.#held, request.op);
    const done =
      planned === undefined || planned.taken ? this.#apply(request) : null;
    held?.arrived.resolve();
    await held?.gate.promise;
    if (planned !== undefined) return planned.failure;
    return done ?? { kind: "unavailable" };
  }

  #apply(request: BotConnectorSettingsRequest): BotConnectorSettingsResult {
    switch (request.op) {
      case "standing.list":
        return {
          kind: "ok",
          answer: { op: request.op, standing: [...this.rows] },
        };
      case "standing.allow": {
        const row = rowFor(request.write);
        this.rows = [
          ...this.rows.filter((held) => held.action !== row.action),
          row,
        ];
        return { kind: "ok", answer: { op: request.op, row } };
      }
      case "standing.remove":
        this.rows = this.rows.filter(
          (held) => held.action !== request.query.action,
        );
        return { kind: "ok", answer: { op: request.op } };
      default:
        return { kind: "unavailable" };
    }
  }
}

function take<Entry extends { readonly op: StandingOp }>(
  entries: Entry[],
  op: BotConnectorSettingsRequest["op"],
): Entry | undefined {
  const index = entries.findIndex((entry) => entry.op === op);
  return index === -1 ? undefined : entries.splice(index, 1)[0];
}

class StandingClient extends FakeClient {
  credential = 0;
  readonly #server: StandingServer;

  constructor(server: StandingServer) {
    super((request) => server.answer(request));
    this.#server = server;
  }

  override signIn(): BotConnectorSignIn | null {
    const live = super.signIn();
    return live === null ? null : { ...live, credential: this.credential };
  }

  override send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    switch (request.op) {
      case "standing.list":
        this.#server.sent.push({ op: request.op, action: null, origin });
        break;
      case "standing.allow":
        this.#server.sent.push({
          op: request.op,
          action: request.write.action,
          origin,
        });
        break;
      case "standing.remove":
        this.#server.sent.push({
          op: request.op,
          action: request.query.action,
          origin,
        });
        break;
    }
    return super.send(request, origin);
  }
}

let server: StandingServer;
let client: StandingClient;
let queryClient: QueryClient;

beforeEach(() => {
  startTriggersTest();
  server = new StandingServer();
  client = new StandingClient(server);
  queryClient = createAppQueryClient();
});

afterEach(() => {
  endTriggersTest();
  queryClient.clear();
  focusManager.setFocused(undefined);
});

function wrapper({ children }: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={client}>
        {children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
}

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

function press(run: () => Promise<void>): Promise<void> {
  const pressed: Promise<void>[] = [];
  act(() => {
    pressed.push(run());
  });
  return Promise.all(pressed).then(() => undefined);
}

async function settle(
  ...waits: ReadonlyArray<Promise<unknown>>
): Promise<void> {
  await act(async () => {
    await Promise.all(waits);
  });
}

type Press = "allow" | "askAgain";

const OP_OF = {
  allow: "standing.allow",
  askAgain: "standing.remove",
} as const;

describe("useBotStanding", () => {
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
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
    });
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
