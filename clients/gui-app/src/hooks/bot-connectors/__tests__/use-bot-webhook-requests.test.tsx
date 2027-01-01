import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorWebhookRequest } from "@traycer/protocol/environment/connector-webhooks";
import {
  KEY,
  dialogState,
  deferred,
  setupDialogChannelsHooks,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  createServer,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  request,
  keep,
  drawn,
  NEWEST_AT,
  history,
  arrivals,
  withOutcome,
  cursorOf,
  cursorsRead,
  poll,
  returnToWindow,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-requests-support";
import {
  ALERTS,
  ALERTS_ID,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  useBotWebhookRequestsQuery,
  type WebhookRequestList,
} from "@/hooks/bot-connectors/use-bot-webhooks";

setupDialogChannelsHooks();

/** Read through the hook alone: the dialog draws long lists too slowly. */
describe("refreshing a list with older pages loaded", () => {
  interface MountedList {
    readonly server: Server;
    readonly result: { readonly current: WebhookRequestList };
  }

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  async function showOlder(
    { result }: MountedList,
    expected: number,
  ): Promise<void> {
    const press = result.current.showOlder;
    if (press === null) throw new Error("Show older is not offered");
    await act(async () => {
      press();
      await vi.advanceTimersByTimeAsync(1);
    });
    await waitFor(() => {
      expect(result.current.loadingOlder).toBe(false);
      expect(result.current.rows).toHaveLength(expected);
    });
  }

  /** The hook with the first `pages` pages of `kept` loaded. */
  async function mountPages(
    kept: ReadonlyArray<ConnectorWebhookRequest>,
    pages: number,
  ): Promise<MountedList> {
    const webhooks = webhookServer([ALERTS]);
    webhooks.requests = { [ALERTS_ID]: kept };
    const server = createServer({ channels: [], webhooks });
    const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={dialogState.queryClient}>
        <BotConnectorSettingsClientContext value={server.client}>
          {props.children}
        </BotConnectorSettingsClientContext>
      </QueryClientProvider>
    );
    const { result } = renderHook(
      () => useBotWebhookRequestsQuery(KEY, ALERTS_ID, []),
      { wrapper },
    );
    await waitFor(() => expect(result.current.rows).toHaveLength(50));
    for (let page = 2; page <= pages; page += 1) {
      await showOlder({ server, result }, page * 50);
    }
    return { server, result };
  }

  it("keeps every loaded line through arrivals, at four reads a poll", async () => {
    const kept = history(250);
    const { server, result } = await mountPages(kept, 5);

    expect(await poll(server)).toEqual([undefined]);
    expect(result.current.rows).toEqual(kept);

    const one = [...arrivals(1), ...kept];
    keep(server, one);
    expect(await poll(server)).toEqual([
      undefined,
      cursorOf(one[49]),
      cursorOf(one[99]),
      cursorOf(one[149]),
    ]);
    expect(result.current.rows).toEqual(one);

    // The stretches the last poll left out were read longest ago.
    const two = [...arrivals(2), ...kept];
    keep(server, two);
    expect(await poll(server)).toEqual([
      undefined,
      cursorOf(one[199]),
      cursorOf(one[249]),
      cursorOf(two[49]),
    ]);
    expect(result.current.rows).toEqual(two);
  });

  it("loads nothing below where the person stopped when requests arrive", async () => {
    const kept = history(300);
    const { server, result } = await mountPages(kept, 2);

    const one = [...arrivals(1), ...kept];
    keep(server, one);
    expect(await poll(server)).toEqual([
      undefined,
      cursorOf(one[49]),
      cursorOf(one[99]),
    ]);
    expect(result.current.rows).toEqual(one.slice(0, 101));

    const two = [...arrivals(2), ...kept];
    keep(server, two);
    expect(await poll(server)).toEqual([
      undefined,
      cursorOf(two[49]),
      cursorOf(two[99]),
    ]);
    expect(result.current.rows).toEqual(two.slice(0, 102));

    await showOlder({ server, result }, 152);
    expect(cursorsRead(server).at(-1)).toBe(cursorOf(kept[99]));
    expect(result.current.rows).toEqual(two.slice(0, 152));
  });

  it("leaves no hole when more requests arrive between polls than one read answers", async () => {
    const kept = history(100);
    const { server, result } = await mountPages(kept, 2);

    const burst = [...arrivals(60), ...kept];
    keep(server, burst);

    expect(await poll(server)).toEqual([
      undefined,
      cursorOf(burst[49]),
      cursorOf(burst[99]),
      cursorOf(burst[149]),
    ]);
    expect(result.current.rows).toEqual(burst);
  });

  it("keeps all lines and reads four stretches on a return to the window", async () => {
    const kept = withOutcome(history(300), 120, "paused");
    const { server, result } = await mountPages(kept, 6);
    const opened = cursorsRead(server).length;

    // Another editor sent it meanwhile.
    const sent = withOutcome(kept, 120, "delivered");
    keep(server, sent);
    returnToWindow();
    await drawn();

    expect(cursorsRead(server).slice(opened)).toEqual([
      undefined,
      cursorOf(kept[49]),
      cursorOf(kept[99]),
      cursorOf(kept[149]),
    ]);
    expect(result.current.rows).toEqual(sent);
  });

  it("still refreshes for a return to the window that Show older cut short", async () => {
    const kept = withOutcome(history(150), 60, "paused");
    const { server, result } = await mountPages(kept, 2);
    const opened = cursorsRead(server).length;
    const sent = withOutcome(kept, 60, "delivered");
    keep(server, sent);
    const gate = deferred();
    server.state.webhooks.requestHolds.head = gate.promise;

    returnToWindow();
    await waitFor(() =>
      expect(cursorsRead(server).slice(opened)).toEqual([undefined]),
    );
    await showOlder({ server, result }, 150);
    gate.resolve();
    await drawn();

    expect(cursorsRead(server).slice(opened)).toEqual([
      undefined,
      cursorOf(kept[99]),
      undefined,
      cursorOf(kept[49]),
      cursorOf(kept[99]),
    ]);
    expect(result.current.rows).toEqual(sent);
  });

  it("reads only the newest lines and the stretch of a waiting request in a quiet poll", async () => {
    const kept = withOutcome(history(300), 275, "waiting");
    const { server, result } = await mountPages(kept, 6);
    const delivered = withOutcome(kept, 275, "delivered");
    keep(server, delivered);

    expect(await poll(server)).toEqual([undefined, cursorOf(kept[249])]);

    expect(result.current.rows).toEqual(delivered);
  });

  it("shows arrivals while the stretch of a waiting request can't be read, and asks for it again", async () => {
    const kept = withOutcome(history(250), 220, "waiting");
    const fifth = cursorOf(kept[199]);
    const { server, result } = await mountPages(kept, 5);
    server.state.webhooks.requestFailures[fifth] = { kind: "unavailable" };
    const one = [...arrivals(1), ...kept];
    keep(server, one);

    expect(await poll(server)).toEqual([
      undefined,
      fifth,
      cursorOf(one[49]),
      cursorOf(one[99]),
    ]);
    expect(result.current.rows).toEqual(one);

    server.state.webhooks.requestFailures[fifth] = undefined;
    const delivered = withOutcome(one, 221, "delivered");
    keep(server, delivered);

    expect(await poll(server)).toEqual([undefined, fifth]);
    expect(result.current.rows).toEqual(delivered);
  });

  it("reads past a page in outage, and reads that page at the next quiet poll", async () => {
    const kept = withOutcome(
      withOutcome(history(150), 60, "paused"),
      120,
      "paused",
    );
    const second = cursorOf(kept[49]);
    const { server, result } = await mountPages(kept, 3);
    const opened = cursorsRead(server).length;
    // Another editor sent both meanwhile.
    const thirdSent = withOutcome(kept, 120, "delivered");
    const bothSent = withOutcome(thirdSent, 60, "delivered");
    keep(server, bothSent);
    server.state.webhooks.requestFailures[second] = { kind: "unavailable" };

    returnToWindow();
    await drawn();

    expect(cursorsRead(server).slice(opened)).toEqual([
      undefined,
      second,
      cursorOf(kept[99]),
    ]);
    expect(result.current.rows).toEqual(thirdSent);

    server.state.webhooks.requestFailures[second] = undefined;

    expect(await poll(server)).toEqual([undefined, second]);
    expect(result.current.rows).toEqual(bothSent);
  });

  it("follows a waiting request while a page owed before it stays in outage", async () => {
    const kept = withOutcome(history(200), 120, "waiting");
    const second = cursorOf(kept[49]);
    const third = cursorOf(kept[99]);
    const { server, result } = await mountPages(kept, 4);
    server.state.webhooks.requestFailures[second] = { kind: "unavailable" };
    // Leaves the second page owed from longer ago than the third.
    returnToWindow();
    await drawn();
    expect(result.current.rows).toEqual(kept);

    const delivered = withOutcome(kept, 120, "delivered");
    keep(server, delivered);

    expect(await poll(server)).toEqual([undefined, second, third]);
    expect(result.current.rows).toEqual(delivered);
  });

  it("keeps the last line of an expanded list that shrank to one page when a request arrives", async () => {
    const kept = history(51);
    const { server, result } = await mountPages(kept, 1);
    await showOlder({ server, result }, 51);
    expect(result.current.showOlder).toBeNull();

    const fewer = kept.filter(({ id }) => id !== "r-10");
    keep(server, fewer);
    await poll(server);
    expect(result.current.rows).toEqual(fewer);
    expect(result.current.showOlder).toBeNull();

    const one = [...arrivals(1), ...fewer];
    keep(server, one);
    await poll(server);

    expect(result.current.rows).toEqual(one);
    expect(result.current.showOlder).toBeNull();
  });

  it("reads the stretch a summary moved out of before any other", async () => {
    const kept = history(250).map((line, index) =>
      index === 220
        ? {
            ...request("repeat-group", null, "repeat"),
            at: line.at,
            count: 2,
          }
        : line,
    );
    const { server, result } = await mountPages(kept, 5);

    const moved = [
      { ...kept[220], at: new Date(NEWEST_AT + 1_000).toISOString() },
      ...kept.map((line, index) =>
        index === 220 ? { ...line, id: "repeat-older", count: 1 } : line,
      ),
    ];
    keep(server, moved);

    expect(await poll(server)).toEqual([
      undefined,
      cursorOf(kept[199]),
      cursorOf(moved[49]),
      cursorOf(moved[99]),
    ]);
    expect(result.current.rows).toEqual(moved);
  });

  it("stops growing with arrivals at 2,000 lines, but keeps more that a person loaded", async () => {
    const kept = history(2_000);
    const { server, result } = await mountPages(kept, 40);
    expect(result.current.showOlder).toBeNull();

    const grown = [...arrivals(1), ...kept];
    keep(server, grown);
    await poll(server);

    expect(result.current.rows).toEqual(grown.slice(0, 1_951));

    await showOlder({ server, result }, 2_001);
    expect(cursorsRead(server).at(-1)).toBe(cursorOf(grown[1_950]));
    await poll(server);

    expect(result.current.rows).toEqual(grown);
  });
});
