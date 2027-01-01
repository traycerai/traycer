import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deferred,
  setupDialogChannelsHooks,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  request,
  openServer,
  openRequests,
  keep,
  lines,
  lineAt,
  drawn,
  NEWEST_AT,
  history,
  arrivals,
  cursorOf,
  cursorsRead,
  poll,
  returnToWindow,
  TITLE,
  titles,
  titlesOf,
  showOlder,
  openPages,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-requests-support";
import {
  ALERTS,
  ALERTS_ID,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";

setupDialogChannelsHooks();

describe("older webhook requests", () => {
  const NOT_LOADED = "Couldn’t load recent requests.";

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  function expectNoList(): void {
    expect(screen.getByText(NOT_LOADED)).not.toBeNull();
    expect(screen.queryAllByText(TITLE)).toEqual([]);
    expect(screen.queryByText("Show older")).toBeNull();
  }

  it.each([49, 50])("does not offer Show older for %s lines", async (count) => {
    await openRequests(history(count));

    expect(titles()).toHaveLength(count);
    expect(screen.queryByText("Show older")).toBeNull();
  });

  it("appends the next page from Show older in order", async () => {
    const kept = history(51);
    const { server, user } = await openRequests(kept);

    await showOlder(user, 51);

    expect(titles()).toEqual(titlesOf(kept));
    expect(cursorsRead(server)).toEqual([undefined, cursorOf(kept[49])]);
    expect(screen.queryByText("Show older")).toBeNull();
  });

  it("retries a failed append from the same Show older button", async () => {
    const kept = history(51);
    const end = cursorOf(kept[49]);
    const { server, user } = await openRequests(kept);
    server.state.webhooks.requestFailures[end] = { kind: "unavailable" };

    await user.click(screen.getByText("Show older"));
    await drawn();

    expect(titles()).toEqual(titlesOf(kept.slice(0, 50)));
    expect(cursorsRead(server)).toEqual([undefined, end]);
    expect(
      screen.getByText("Couldn't load older requests. Try again."),
    ).not.toBeNull();

    server.state.webhooks.requestFailures[end] = undefined;
    await showOlder(user, 51);

    expect(
      screen.queryByText("Couldn't load older requests. Try again."),
    ).toBeNull();
    expect(cursorsRead(server)).toEqual([undefined, end, end]);
  });

  it("stops when the next page cursor does not move older", async () => {
    const kept = history(51);
    const end = cursorOf(kept[49]);
    const webhooks = webhookServer([ALERTS]);
    webhooks.requestPages[ALERTS_ID] = [
      { requests: kept.slice(0, 50), nextCursor: end },
      { before: end, requests: kept.slice(50), nextCursor: end },
    ];
    const { server, user } = await openServer(webhooks);

    await showOlder(user, 51);

    expect(screen.queryByText("Show older")).toBeNull();
    expect(cursorsRead(server)).toEqual([undefined, end]);
  });

  it("stays at the newest 50 through an arrival until Show older is pressed", async () => {
    const kept = history(100);
    const { server, user } = await openRequests(kept);
    const one = [...arrivals(1), ...kept];
    keep(server, one);

    expect(await poll(server)).toEqual([undefined]);
    expect(titles()).toEqual(titlesOf(one.slice(0, 50)));

    await showOlder(user, 100);
    expect(cursorsRead(server).at(-1)).toBe(cursorOf(one[49]));
    expect(titles()).toEqual(titlesOf(one.slice(0, 100)));
  });

  it("gives the rest of an older group its own line when its summary moves to the top", async () => {
    const kept = history(52);
    const group = {
      ...request("repeat-group", null, "repeat"),
      at: kept[50].at,
      count: 2,
    };
    // The older of the two repeats: the last record the page consumed.
    const rest = {
      ...request("repeat-older", null, "repeat"),
      at: new Date(Date.parse(group.at) - 500).toISOString(),
    };
    const oldest = kept[51];
    const webhooks = webhookServer([ALERTS]);
    webhooks.requestPages[ALERTS_ID] = [
      { requests: kept.slice(0, 50), nextCursor: cursorOf(kept[49]) },
      {
        before: cursorOf(kept[49]),
        requests: [group],
        nextCursor: cursorOf(rest),
      },
      { before: cursorOf(rest), requests: [oldest] },
    ];
    const { server, user } = await openServer(webhooks);
    await user.click(screen.getByText("Show older"));
    await screen.findByText("2 requests");
    await drawn();
    await showOlder(user, 51);

    const moved = {
      ...group,
      at: new Date(NEWEST_AT + 1_000).toISOString(),
    };
    const head = [moved, ...kept.slice(0, 49)];
    server.state.webhooks.requestPages[ALERTS_ID] = [
      { requests: head, nextCursor: cursorOf(kept[48]) },
      {
        before: cursorOf(kept[48]),
        requests: [kept[49], rest],
        nextCursor: cursorOf(rest),
      },
      { before: cursorOf(rest), requests: [oldest] },
    ];

    expect(await poll(server)).toEqual([
      undefined,
      cursorOf(kept[48]),
      cursorOf(rest),
    ]);
    expect(lines()).toHaveLength(53);
    expect(within(lineAt(0)).getByText("2 requests")).not.toBeNull();
    expect(within(lineAt(50)).getByText("Request 49")).not.toBeNull();
    expect(within(lineAt(51)).getByText("1 request")).not.toBeNull();
    expect(within(lineAt(52)).getByText("Request 51")).not.toBeNull();
  });

  it("drops both expanded pages when a head refresh loses access", async () => {
    const { server } = await openPages(history(51), 2);
    server.state.webhooks.requestFailures.head = { kind: "forbidden" };

    expect(await poll(server)).toEqual([undefined]);

    expectNoList();
  });

  it("clears the list when a refresh may read the newest lines but not an older stretch", async () => {
    const kept = history(51);
    const older = cursorOf(kept[49]);
    const { server } = await openPages(kept, 2);
    const opened = cursorsRead(server).length;
    server.state.webhooks.requestFailures[older] = { kind: "forbidden" };

    returnToWindow();
    await drawn();

    expect(cursorsRead(server).slice(opened)).toEqual([undefined, older]);
    expectNoList();
  });

  it("ignores a Show older answer that arrives after the newest lines were denied", async () => {
    const kept = history(51);
    const older = cursorOf(kept[49]);
    const { server, user } = await openRequests(kept);
    const late = deferred();
    server.state.webhooks.requestHolds[older] = late.promise;
    await user.click(screen.getByText("Show older"));
    await waitFor(() =>
      expect(cursorsRead(server)).toEqual([undefined, older]),
    );

    server.state.webhooks.requestFailures.head = { kind: "forbidden" };
    returnToWindow();
    await screen.findByText(NOT_LOADED);
    late.resolve();
    await drawn();

    expectNoList();
  });

  it("ignores newest lines that arrive after Show older was denied", async () => {
    const kept = history(51);
    const older = cursorOf(kept[49]);
    const { server, user } = await openRequests(kept);
    const late = deferred();
    server.state.webhooks.requestHolds.head = late.promise;
    returnToWindow();
    await waitFor(() =>
      expect(cursorsRead(server)).toEqual([undefined, undefined]),
    );

    server.state.webhooks.requestFailures[older] = { kind: "not_found" };
    await user.click(screen.getByText("Show older"));
    await screen.findByText(NOT_LOADED);
    late.resolve();
    await drawn();

    expectNoList();
  });
});
