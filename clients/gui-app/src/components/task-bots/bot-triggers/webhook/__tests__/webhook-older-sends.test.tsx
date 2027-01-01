import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorWebhookRequest } from "@traycer/protocol/environment/connector-webhooks";
import {
  deferred,
  setupDialogChannelsHooks,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  openRequests,
  keep,
  pass,
  drawn,
  history,
  withOutcome,
  cursorOf,
  cursorsRead,
  poll,
  titles,
  titlesOf,
  showOlder,
  openPages,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-requests-support";
import { ALERTS_ID } from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";

setupDialogChannelsHooks();

describe("older webhook requests", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  function lineOf(title: string): HTMLElement {
    const line = screen.getByText(title).closest("li");
    if (line === null) throw new Error(`no request line ${title}`);
    return line;
  }

  function sendButtonOf(title: string): HTMLElement | null {
    return within(lineOf(title)).queryByRole("button", {
      name: `Send to bot: ${title}`,
    });
  }

  async function pressSend(user: UserEvent, title: string): Promise<void> {
    await user.click(
      within(lineOf(title)).getByRole("button", {
        name: `Send to bot: ${title}`,
      }),
    );
  }

  /** The server takes a Send of `line`, and the bot doesn't have it yet. */
  function answerSendWaiting(
    server: Server,
    line: ConnectorWebhookRequest,
  ): void {
    server.state.webhooks.requestSendAnswers[line.id] = {
      kind: "ok",
      answer: {
        op: "webhooks.requests.send",
        request: { ...line, outcome: "waiting", canSend: false },
      },
    };
  }

  it("sends a request of the sixth page and reads it Delivered in its place", async () => {
    const kept = withOutcome(history(300), 275, "paused");
    const { server, user } = await openPages(kept, 6);
    const sixth = cursorOf(kept[249]);
    const gate = deferred();
    server.state.webhooks.requestHolds[sixth] = gate.promise;
    answerSendWaiting(server, kept[275]);
    keep(server, withOutcome(kept, 275, "delivered"));
    const opened = cursorsRead(server).length;

    await pressSend(user, "Request 275");
    await waitFor(() =>
      expect(cursorsRead(server).slice(opened)).toEqual([undefined, sixth]),
    );
    await pass(1);

    expect(within(lineOf("Request 275")).getByText("Waiting")).not.toBeNull();
    expect(titles()).toEqual(titlesOf(kept));

    gate.resolve();
    await drawn();

    expect(within(lineOf("Request 275")).getByText("Delivered")).not.toBeNull();
    expect(titles()).toEqual(titlesOf(kept));
    expect(cursorsRead(server).slice(opened)).toEqual([
      undefined,
      sixth,
      cursorOf(kept[49]),
      cursorOf(kept[99]),
    ]);
    expect(opsOf(server, "webhooks.requests.send")).toEqual([
      expect.objectContaining({ bindingId: ALERTS_ID, requestId: "r-275" }),
    ]);
  });

  it("follows pending sends on two older pages until both are delivered", async () => {
    const kept = withOutcome(
      withOutcome(history(150), 60, "paused"),
      120,
      "paused",
    );
    const { server, user } = await openPages(kept, 3);

    answerSendWaiting(server, kept[60]);
    const oneWaiting = withOutcome(kept, 60, "waiting");
    keep(server, oneWaiting);
    await pressSend(user, "Request 60");
    await drawn();
    answerSendWaiting(server, kept[120]);
    keep(server, withOutcome(oneWaiting, 120, "waiting"));
    await pressSend(user, "Request 120");
    await drawn();

    expect(within(lineOf("Request 60")).getByText("Waiting")).not.toBeNull();
    expect(within(lineOf("Request 120")).getByText("Waiting")).not.toBeNull();
    expect(
      opsOf(server, "webhooks.requests.send").map(({ requestId }) => requestId),
    ).toEqual(["r-60", "r-120"]);

    keep(
      server,
      withOutcome(withOutcome(kept, 60, "delivered"), 120, "delivered"),
    );
    const sent = cursorsRead(server).length;
    await pass(1_100);
    await drawn();

    expect(within(lineOf("Request 60")).getByText("Delivered")).not.toBeNull();
    expect(within(lineOf("Request 120")).getByText("Delivered")).not.toBeNull();
    expect(cursorsRead(server).slice(sent)).toEqual([
      undefined,
      cursorOf(kept[49]),
      cursorOf(kept[99]),
    ]);
  });

  it("marks an older gone answer expired when its follow-up refresh fails", async () => {
    const kept = withOutcome(history(51), 50, "paused");
    const { server, user } = await openPages(kept, 2);
    const opened = cursorsRead(server).length;
    server.state.webhooks.requestSendFailures["r-50"] = {
      kind: "webhook_refused",
      code: "WEBHOOK_REQUEST_GONE",
    };
    server.state.webhooks.requestFailures.head = { kind: "unavailable" };

    await pressSend(user, "Request 50");
    await drawn();

    expect(within(lineOf("Request 50")).getByText("Expired")).not.toBeNull();
    expect(sendButtonOf("Request 50")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(cursorsRead(server).slice(opened)).toEqual([undefined]);
  });

  it.each<
    [string, ConnectorWebhookRequest["outcome"], string, readonly string[]]
  >([
    [
      "offers it again when it did not go",
      "paused",
      "Couldn’t send · no connection",
      ["alert", "button"],
    ],
    ["reads Delivered when it went", "delivered", "Delivered", []],
  ])(
    "says an older Send had no connection until a read answers, then %s",
    async (_name, outcome, words, controls) => {
      const kept = withOutcome(history(51), 50, "paused");
      const { server, user } = await openPages(kept, 2);
      const opened = cursorsRead(server).length;
      const gate = deferred();
      server.state.webhooks.requestSendFailures["r-50"] = {
        kind: "unavailable",
      };
      server.state.webhooks.requestFailures.head = { kind: "unavailable" };
      server.state.webhooks.requestHolds.head = gate.promise;
      const expectNoConnection = (): void => {
        const line = within(lineOf("Request 50"));
        expect(line.getByRole("alert").textContent).toBe(
          "Couldn’t send · no connection",
        );
        expect(line.queryByText("Paused")).toBeNull();
        expect(line.queryByText("Waiting")).toBeNull();
        expect(line.queryByRole("button")).toBeNull();
      };

      await pressSend(user, "Request 50");
      await waitFor(() =>
        expect(cursorsRead(server).slice(opened)).toEqual([undefined]),
      );
      await pass(1);
      expectNoConnection();

      gate.resolve();
      await drawn();
      expectNoConnection();
      expect(await poll(server)).toEqual([undefined]);
      expectNoConnection();

      server.state.webhooks.requestFailures.head = undefined;
      keep(server, withOutcome(kept, 50, outcome));
      expect(await poll(server)).toEqual([undefined, cursorOf(kept[49])]);

      const line = within(lineOf("Request 50"));
      expect(line.getByText(words)).not.toBeNull();
      expect(
        ["alert", "button"].filter((role) => line.queryByRole(role) !== null),
      ).toEqual(controls);
    },
  );

  it("offers an unanswered Send of the newest lines again after Show older came before the next poll", async () => {
    const kept = withOutcome(history(51), 5, "paused");
    const { server, user } = await openRequests(kept);
    server.state.webhooks.requestSendFailures["r-5"] = { kind: "unavailable" };
    server.state.webhooks.requestFailures.head = { kind: "unavailable" };
    await pressSend(user, "Request 5");
    await drawn();
    expect(within(lineOf("Request 5")).getByRole("alert").textContent).toBe(
      "Couldn’t send · no connection",
    );
    expect(sendButtonOf("Request 5")).toBeNull();

    server.state.webhooks.requestFailures.head = undefined;
    await showOlder(user, 51);
    await poll(server);

    expect(sendButtonOf("Request 5")).not.toBeNull();
  });
});
