import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { TelegramChannelResponse } from "@traycer/protocol/environment/connector-telegram";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT,
  TELEGRAM_CONNECTION_ID,
  TELEGRAM_INSTALL_KEY,
  TELEGRAM_SETUP_ID,
  createServer,
  createTelegramServer,
  opsOf,
  signIn,
  signOut,
  storedPicture,
  telegramCodeUrl,
  telegramConnected,
  telegramRead,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotChannelsQuery } from "@/hooks/bot-connectors/use-bot-channels-query";
import {
  useBotTelegram,
  type BotTelegram,
  type TelegramCode,
  type TelegramStanding,
} from "@/hooks/bot-connectors/use-bot-telegram";
import { createAppQueryClient } from "@/lib/query-client";
import { savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { RunnerHostContext } from "@/providers/runner-host-context";

const OTHER_BOT: ConnectorBotKey = { ...BOT, botChatId: "chat-2" };

const WAITING = telegramRead({
  kind: "waiting",
  setupId: TELEGRAM_SETUP_ID,
  endsAt: Date.parse("2027-01-01T00:00:00.000Z"),
  startedByMe: true,
  startedByName: "Sam",
});
/** The second setup the fake server makes. */
const LATE_SETUP_ID = "44444444-4444-4444-8444-000000000002";
const RAN_OUT = telegramRead({ kind: "ran_out", setupId: TELEGRAM_SETUP_ID });
const UNFINISHED = telegramRead({
  kind: "unfinished",
  setupId: TELEGRAM_SETUP_ID,
  username: "triage_bot",
});
const GONE = telegramRead({
  kind: "gone",
  installKey: TELEGRAM_INSTALL_KEY,
  username: "triage_bot",
});
const CONNECTED = telegramRead(telegramConnected({}));
const CANNOT_READ: TelegramChannelResponse = {
  ...CONNECTED,
  notices: [{ kind: "cannot_read_groups" }],
};
const REJOIN: TelegramChannelResponse = {
  ...CONNECTED,
  notices: [{ kind: "rejoin_groups", count: 2 }],
};
const MINUTE = 60_000;

let queryClient: QueryClient;
let runnerHost: MockRunnerHost;

beforeEach(() => {
  queryClient = createAppQueryClient();
  runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.test/sign-in",
    authnBaseUrl: "https://auth.traycer.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
  });
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  coolAllEpics();
  signOut();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

interface Props {
  readonly bot: ConnectorBotKey;
  readonly offered: boolean;
  readonly canEdit: boolean;
}

const EDITOR: Props = { bot: BOT, offered: true, canEdit: true };

function mountHook(server: Server, initial: Props) {
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext value={runnerHost}>
        <BotConnectorSettingsClientContext value={server.client}>
          {props.children}
        </BotConnectorSettingsClientContext>
      </RunnerHostContext>
    </QueryClientProvider>
  );
  return renderHook(
    (props: Props) => {
      useBotChannelsQuery(props.bot);
      return useBotTelegram({ ...props, listedLook: undefined });
    },
    { wrapper, initialProps: initial },
  );
}

/** Mounts and waits for the first Telegram read. */
async function mountRead(server: Server, props: Props) {
  const view = mountHook(server, props);
  await waitFor(() => expect(view.result.current.standing).not.toBeNull());
  return view;
}

function writesOf(server: Server): BotConnectorSettingsRequest[] {
  return server.requests.filter(
    (request) =>
      request.op === "channels.update" ||
      (request.op.startsWith("telegram.") && request.op !== "telegram.get"),
  );
}

/** Lets reads answer and timers up to `elapsed` milliseconds later run. */
async function advance(elapsed: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(elapsed);
  });
}

async function release(gate: PromiseWithResolvers<void>): Promise<void> {
  await act(async () => {
    gate.resolve();
    await gate.promise;
  });
}

async function idle(): Promise<void> {
  await waitFor(() => {
    expect(queryClient.isMutating()).toBe(0);
    expect(queryClient.isFetching()).toBe(0);
  });
}

describe("reading a bot's Telegram", () => {
  it("asks nothing where Telegram isn't offered", async () => {
    const server = createTelegramServer({ telegram: CONNECTED });
    const { result } = mountHook(server, { ...EDITOR, offered: false });
    await idle();

    expect(result.current.standing).toBeNull();
    expect(opsOf(server, "telegram.get")).toEqual([]);
  });

  it("stands as nothing when the server has no such read", async () => {
    const server = createServer({});
    const { result } = mountHook(server, EDITOR);
    await waitFor(() =>
      expect(opsOf(server, "telegram.get").length).toBeGreaterThan(0),
    );
    await idle();

    expect(result.current.standing).toBeNull();
  });

  it("reads every three seconds while it waits, stops once connected and refreshes the bot's other reads", async () => {
    vi.useFakeTimers();
    const server = createTelegramServer({ telegram: WAITING });
    const { result } = mountHook(server, EDITOR);
    await advance(1);
    expect(opsOf(server, "telegram.get")).toHaveLength(1);

    await advance(2_990);
    expect(opsOf(server, "telegram.get")).toHaveLength(1);
    await advance(20);
    expect(opsOf(server, "telegram.get")).toHaveLength(2);
    expect(opsOf(server, "channels.list")).toHaveLength(1);

    server.state.telegram = CONNECTED;
    await advance(3_000);
    await advance(10);
    expect(result.current.standing?.kind).toBe("connected");
    expect(opsOf(server, "channels.list")).toHaveLength(2);
    const reads = opsOf(server, "telegram.get").length;
    await advance(30_000);
    expect(opsOf(server, "telegram.get")).toHaveLength(reads);
  });

  it.each([
    ["a code that ran out", RAN_OUT],
    ["an unfinished bot", UNFINISHED],
    ["groups to be added to again", REJOIN],
    ["groups it can't read", CANNOT_READ],
  ])(
    "asks again every fifteen seconds about %s, until the answer has nothing left to change",
    async (_name, telegram) => {
      vi.useFakeTimers();
      const server = createTelegramServer({ telegram });
      const { result } = mountHook(server, EDITOR);
      await advance(1);
      expect(result.current.standing).toEqual(telegram.state);

      await advance(14_990);
      expect(opsOf(server, "telegram.get")).toHaveLength(1);
      server.state.telegram = CONNECTED;
      await advance(20);
      expect(opsOf(server, "telegram.get")).toHaveLength(2);
      expect(result.current.standing).toEqual(CONNECTED.state);
      expect(result.current.notices).toEqual([]);

      await advance(MINUTE);
      expect(opsOf(server, "telegram.get")).toHaveLength(2);
    },
  );

  it("does not ask again about a bot that isn't there", async () => {
    vi.useFakeTimers();
    const server = createTelegramServer({});
    mountHook(server, EDITOR);

    await advance(MINUTE);

    expect(opsOf(server, "telegram.get")).toHaveLength(1);
  });

  it("stops asking about a code that ran out while the window is hidden, and starts again on the return", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const server = createTelegramServer({ telegram: RAN_OUT });
    mountHook(server, EDITOR);
    const reads = () => opsOf(server, "telegram.get").length;
    await advance(1);

    hidden.mockReturnValue(true);
    // The read that was already due still goes.
    await advance(15_010);
    const whileHidden = reads();
    await advance(MINUTE);
    expect(reads()).toBe(whileHidden);

    hidden.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await advance(1);
    expect(reads()).toBe(whileHidden + 1);
    await advance(15_010);
    expect(reads()).toBe(whileHidden + 2);
  });

  it("goes on following a code that waits while the window is hidden", async () => {
    vi.useFakeTimers();
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const server = createTelegramServer({ telegram: WAITING });
    mountHook(server, EDITOR);
    await advance(1);

    await advance(3_010);
    await advance(3_010);

    expect(opsOf(server, "telegram.get")).toHaveLength(3);
  });

  it("asks no more about a code that ran out once unmounted", async () => {
    vi.useFakeTimers();
    const server = createTelegramServer({ telegram: RAN_OUT });
    const { unmount } = mountHook(server, EDITOR);
    await advance(1);
    await advance(15_010);
    expect(opsOf(server, "telegram.get")).toHaveLength(2);

    unmount();
    await advance(MINUTE);

    expect(opsOf(server, "telegram.get")).toHaveLength(2);
  });

  it("reads again on focus and on an unlocked resume, and not once unmounted", async () => {
    const server = createTelegramServer({});
    const { unmount } = await mountRead(server, EDITOR);
    const reads = () => opsOf(server, "telegram.get").length;
    await idle();

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(reads()).toBe(2));
    await idle();

    act(() => {
      runnerHost.emitSystemResumed({
        backgroundedForMs: 1_000,
        screenLocked: true,
      });
      runnerHost.emitSystemResumed({
        backgroundedForMs: 1_000,
        screenLocked: false,
      });
    });
    await waitFor(() => expect(reads()).toBe(3));
    await idle();

    unmount();
    act(() => {
      window.dispatchEvent(new Event("focus"));
      runnerHost.emitSystemResumed({
        backgroundedForMs: 1_000,
        screenLocked: false,
      });
    });
    expect(reads()).toBe(3);
  });
});

describe("a reread that fails over a remembered answer", () => {
  it("counts as unread only until a read since mounting answers", async () => {
    queryClient.setDefaultOptions({ queries: { retryDelay: 0 } });
    const server = createTelegramServer({});
    const first = await mountRead(server, EDITOR);
    await idle();
    first.unmount();

    server.state.telegramReadFailure = { kind: "unavailable" };
    const { result } = mountHook(server, EDITOR);
    await waitFor(() => expect(result.current.unreadSinceMount).not.toBeNull());

    expect(result.current.unread).toBeNull();
    expect(result.current.standing).toEqual({ kind: "none" });
  });
});

describe("codes", () => {
  it("stands as waiting before the server answers, then holds the code and reuses it", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createTelegramServer({ telegramClaimGate: gate.promise });
    const { result } = await mountRead(server, EDITOR);

    act(() => {
      void result.current.openCode();
    });
    await waitFor(() =>
      expect(opsOf(server, "telegram.claim")).toHaveLength(1),
    );
    expect(result.current.standing).toEqual({ kind: "waiting" });
    expect(result.current.code).toBeNull();

    await release(gate);
    await waitFor(() => expect(result.current.code).not.toBeNull());
    expect(result.current.code?.url).toBe(telegramCodeUrl(1));

    const held = result.current.code;
    await act(async () => {
      expect(await result.current.openCode()).toEqual(held);
    });
    expect(opsOf(server, "telegram.claim")).toHaveLength(1);
  });

  it("sends one claim for two presses at once", async () => {
    const server = createTelegramServer({});
    const { result } = await mountRead(server, EDITOR);

    await act(async () => {
      await Promise.all([result.current.openCode(), result.current.openCode()]);
    });
    await idle();

    expect(opsOf(server, "telegram.claim")).toHaveLength(1);
  });

  it("says how many bots there are at the limit, and tries past it", async () => {
    const server = createTelegramServer({
      telegramClaimFailure: { kind: "telegram_limit", count: 20 },
    });
    const { result } = await mountRead(server, EDITOR);

    await act(async () => {
      await result.current.openCode();
    });
    expect(result.current.standing).toEqual({ kind: "limit", count: 20 });

    server.state.telegramClaimFailure = null;
    await act(async () => {
      await result.current.tryAnyway();
    });
    expect(
      opsOf(server, "telegram.claim").map((claim) => claim.write.overLimit),
    ).toEqual([false, true]);
  });

  it("shows the connected bot, and no message, for a claim refused as already connected", async () => {
    const server = createTelegramServer({
      telegramClaimFailure: { kind: "telegram_connected" },
    });
    const { result } = await mountRead(server, EDITOR);
    server.state.telegram = CONNECTED;
    const error = vi.spyOn(toast, "error");

    await act(async () => {
      await result.current.openCode();
    });

    await waitFor(() =>
      expect(result.current.standing?.kind).toBe("connected"),
    );
    expect(error).not.toHaveBeenCalled();
  });

  it("says no code came for any other refusal", async () => {
    const server = createTelegramServer({
      telegramClaimFailure: { kind: "unavailable" },
    });
    const { result } = await mountRead(server, EDITOR);

    await act(async () => {
      await result.current.openCode();
    });

    expect(result.current.standing).toEqual({ kind: "no_code" });
  });

  it("keeps the code on screen until the renewed one is there", async () => {
    const server = createTelegramServer({});
    const { result } = await mountRead(server, EDITOR);
    await act(async () => {
      await result.current.openCode();
    });
    const gate = Promise.withResolvers<void>();
    server.state.telegramClaimGate = gate.promise;

    act(() => result.current.renewCode());
    await waitFor(() =>
      expect(opsOf(server, "telegram.claim")).toHaveLength(2),
    );
    expect(result.current.code?.url).toBe(telegramCodeUrl(1));

    await release(gate);
    await waitFor(() =>
      expect(result.current.code?.url).toBe(telegramCodeUrl(2)),
    );
  });

  it("keeps the presses off a code that a failed cancel put back, until its cancelled renewal has ended", async () => {
    const server = createTelegramServer({});
    const { result } = await mountRead(server, EDITOR);
    await act(async () => {
      await result.current.openCode();
    });
    const gate = Promise.withResolvers<void>();
    server.state.telegramClaimGate = gate.promise;
    act(() => result.current.renewCode());
    await waitFor(() =>
      expect(opsOf(server, "telegram.claim")).toHaveLength(2),
    );
    server.state.telegramWriteFailure = { kind: "unavailable" };

    act(() => result.current.cancel());
    await waitFor(() =>
      expect(result.current.code?.url).toBe(telegramCodeUrl(1)),
    );
    server.state.telegramWriteFailure = null;
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(result.current.busy).toBe(true);

    await release(gate);
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.standing).toEqual({ kind: "none" });
  });

  it("drops the row at once on a cancel before the code, then ends the claim's setup", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createTelegramServer({ telegramClaimGate: gate.promise });
    const { result } = await mountRead(server, EDITOR);
    act(() => {
      void result.current.openCode();
    });
    await waitFor(() =>
      expect(opsOf(server, "telegram.claim")).toHaveLength(1),
    );

    act(() => result.current.cancel());
    expect(result.current.standing).toEqual({ kind: "none" });
    expect(opsOf(server, "telegram.cancel")).toEqual([]);

    await release(gate);
    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toEqual([
        {
          op: "telegram.cancel",
          write: { ...BOT, setupId: TELEGRAM_SETUP_ID },
        },
      ]),
    );
    await idle();
    expect(result.current.standing).toEqual({ kind: "none" });
    expect(result.current.code).toBeNull();
  });

  it.each([
    ["link", (telegram: BotTelegram) => telegram.plainLink()],
    ["code", (telegram: BotTelegram) => telegram.openCode()],
  ])(
    "keeps the presses off in a new view of the bot until a cancelled %s has ended",
    async (what, claim) => {
      const server = createTelegramServer({});
      const first = await mountRead(server, EDITOR);
      if (what === "link")
        await act(async () => {
          await first.result.current.openCode();
        });
      const gate = Promise.withResolvers<void>();
      server.state.telegramClaimGate = gate.promise;
      act(() => {
        claim(first.result.current).catch(() => undefined);
      });
      await waitFor(() =>
        expect(opsOf(server, "telegram.claim").length).toBeGreaterThan(0),
      );
      act(() => first.result.current.cancel());
      await waitFor(() =>
        expect(first.result.current.standing).toEqual({ kind: "none" }),
      );
      first.unmount();

      const { result } = await mountRead(server, EDITOR);
      await waitFor(() =>
        expect(result.current.standing).toEqual({ kind: "none" }),
      );
      expect(result.current.busy).toBe(true);

      await release(gate);
      await waitFor(() => expect(result.current.busy).toBe(false));
      expect(server.state.telegram.state).toEqual({ kind: "none" });
    },
  );

  it("claims again only after the cancel of the cancelled claim is over", async () => {
    const claimGate = Promise.withResolvers<void>();
    const cancelGate = Promise.withResolvers<void>();
    const server = createTelegramServer({
      telegramClaimGate: claimGate.promise,
      telegramWriteGate: cancelGate.promise,
    });
    const { result } = await mountRead(server, EDITOR);
    act(() => {
      void result.current.openCode();
    });
    await waitFor(() =>
      expect(opsOf(server, "telegram.claim")).toHaveLength(1),
    );
    act(() => result.current.cancel());
    act(() => {
      void result.current.openCode();
    });
    server.state.telegramClaimGate = null;

    await release(claimGate);
    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toHaveLength(1),
    );
    expect(opsOf(server, "telegram.claim")).toHaveLength(1);

    await release(cancelGate);
    await waitFor(() =>
      expect(result.current.code?.url).toBe(telegramCodeUrl(2)),
    );
    expect(writesOf(server).map((request) => request.op)).toEqual([
      "telegram.claim",
      "telegram.cancel",
      "telegram.claim",
    ]);
  });

  it("puts the code back over a new press when the late cancel of the claim before it fails", async () => {
    const claimGate = Promise.withResolvers<void>();
    const nextGate = Promise.withResolvers<void>();
    const failed = vi.spyOn(toast, "error");
    const server = createTelegramServer({
      telegramClaimGate: claimGate.promise,
      telegramWriteFailure: { kind: "unavailable" },
    });
    const { result } = await mountRead(server, EDITOR);
    act(() => {
      void result.current.openCode();
    });
    await waitFor(() =>
      expect(opsOf(server, "telegram.claim")).toHaveLength(1),
    );
    act(() => result.current.cancel());
    act(() => {
      void result.current.openCode();
    });
    expect(result.current.claiming).toBe(true);
    server.state.telegramClaimGate = nextGate.promise;

    await release(claimGate);
    await waitFor(() =>
      expect(opsOf(server, "telegram.claim")).toHaveLength(2),
    );
    expect(failed).toHaveBeenCalledWith("Couldn’t cancel. Try again.");
    expect(result.current.code?.url).toBe(telegramCodeUrl(1));
    expect(result.current.claiming).toBe(false);

    await release(nextGate);
    await idle();
  });

  it("stops asking for a code when the cancel of the waiting setup fails, and shows none once the setup has ended", async () => {
    const gate = Promise.withResolvers<void>();
    const failed = vi.spyOn(toast, "error");
    const server = createTelegramServer({
      telegram: WAITING,
      telegramClaimGate: gate.promise,
      telegramWriteFailure: { kind: "unavailable" },
    });
    const { result } = await mountRead(server, EDITOR);
    act(() => {
      void result.current.openCode();
    });
    await waitFor(() =>
      expect(opsOf(server, "telegram.claim")).toHaveLength(1),
    );

    act(() => result.current.cancel());
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith("Couldn’t cancel. Try again."),
    );
    server.state.telegramWriteFailure = null;
    await release(gate);
    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toHaveLength(2),
    );
    await idle();

    expect(result.current.claiming).toBe(false);
    expect(result.current.standing).toEqual({ kind: "none" });
  });

  it("cancels the setup of the code it holds", async () => {
    const server = createTelegramServer({});
    const { result } = await mountRead(server, EDITOR);
    await act(async () => {
      await result.current.openCode();
    });

    act(() => result.current.cancel());

    await waitFor(() =>
      expect(opsOf(server, "telegram.cancel")).toEqual([
        {
          op: "telegram.cancel",
          write: { ...BOT, setupId: TELEGRAM_SETUP_ID },
        },
      ]),
    );
    expect(result.current.standing).toEqual({ kind: "none" });
  });

  it("drops a code whose setup a later read no longer waits for", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = createTelegramServer({});
    const { result } = await mountRead(server, EDITOR);
    await act(async () => {
      await result.current.openCode();
    });
    await idle();
    expect(result.current.code).not.toBeNull();

    server.state.telegram = RAN_OUT;
    await advance(10);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(result.current.standing?.kind).toBe("ran_out"));
    expect(result.current.code).toBeNull();
  });

  it("keeps a code while the only read is from before its claim", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = createTelegramServer({});
    const { result } = await mountRead(server, EDITOR);
    await idle();
    await advance(10);
    server.state.telegramReadFailure = { kind: "forbidden" };

    await act(async () => {
      await result.current.openCode();
    });
    await idle();

    expect(opsOf(server, "telegram.get").length).toBeGreaterThan(1);
    expect(result.current.standing).toEqual({ kind: "waiting" });
    expect(result.current.code?.url).toBe(telegramCodeUrl(1));
  });

  it("starts clean for another bot", async () => {
    const server = createTelegramServer({});
    const view = await mountRead(server, EDITOR);
    await act(async () => {
      await view.result.current.openCode();
    });
    expect(view.result.current.code).not.toBeNull();

    view.rerender({ ...EDITOR, bot: OTHER_BOT });
    await waitFor(() =>
      expect(view.result.current.standing?.kind).toBe("waiting"),
    );

    expect(view.result.current.code).toBeNull();
  });

  it("claims a fresh code after claimedAt + 10m even when endsAt is 50m in the future", async () => {
    vi.useFakeTimers();
    const server = createTelegramServer({
      telegramCodeLifeMs: 50 * 60_000,
      telegramSetupLifeMs: 120 * 60_000,
    });
    const { result } = mountHook(server, EDITOR);
    await advance(1);
    expect(result.current.standing).not.toBeNull();

    await act(async () => {
      expect((await result.current.openCode())?.url).toBe(telegramCodeUrl(1));
    });
    expect(opsOf(server, "telegram.claim")).toHaveLength(1);

    await advance(10 * 60_000 - 1_000);
    await act(async () => {
      expect((await result.current.openCode())?.url).toBe(telegramCodeUrl(1));
    });
    expect(opsOf(server, "telegram.claim")).toHaveLength(1);

    await advance(1_000);
    expect(result.current.code).toBeNull();
    await act(async () => {
      expect((await result.current.openCode())?.url).toBe(telegramCodeUrl(2));
    });
    expect(opsOf(server, "telegram.claim")).toHaveLength(2);
  });
});

describe("a renewal that is still out when the code ends", () => {
  /** Ten minutes after the claim, the renewal sent at nine has no answer yet. */
  async function endedWhileRenewed() {
    vi.useFakeTimers();
    const server = createTelegramServer({});
    const view = mountHook(server, EDITOR);
    await advance(1);
    await act(async () => {
      await view.result.current.openCode();
    });
    await advance(9 * MINUTE);
    const gate = Promise.withResolvers<void>();
    server.state.telegramClaimGate = gate.promise;
    act(() => view.result.current.renewCode());
    await advance(MINUTE);
    expect(view.result.current.code).toBeNull();
    expect(opsOf(server, "telegram.claim")).toHaveLength(2);
    return { server, gate, view };
  }

  /** Presses for a new code, which shows as asked for before any answer. */
  function pressAgain(result: {
    readonly current: BotTelegram;
  }): Promise<TelegramCode | null> {
    const pressed = Promise.withResolvers<TelegramCode | null>();
    act(() => {
      pressed.resolve(result.current.openCode());
    });
    expect(result.current.claiming).toBe(true);
    return pressed.promise;
  }

  it("is what the next press waits for, with no second claim", async () => {
    const { server, gate, view } = await endedWhileRenewed();

    const pressed = pressAgain(view.result);
    await release(gate);

    expect((await pressed)?.url).toBe(telegramCodeUrl(2));
    await advance(1);
    expect(view.result.current.code?.url).toBe(telegramCodeUrl(2));
    expect(opsOf(server, "telegram.claim")).toHaveLength(2);
  });

  it("says no code came when it fails after that press", async () => {
    const { server, gate, view } = await endedWhileRenewed();
    server.state.telegramClaimFailure = { kind: "unavailable" };

    const pressed = pressAgain(view.result);
    await release(gate);

    expect(await pressed).toBeNull();
    await advance(1);
    expect(view.result.current.standing).toEqual({ kind: "no_code" });
  });

  it("keeps the row away after Dismiss, and ends the setup the late claim made", async () => {
    const { server, gate, view } = await endedWhileRenewed();
    await advance(1);
    expect(view.result.current.standing).toEqual({
      kind: "ran_out",
      setupId: TELEGRAM_SETUP_ID,
    });

    act(() => view.result.current.dismiss());
    await advance(1);
    expect(view.result.current.standing).toEqual({ kind: "none" });
    expect(opsOf(server, "telegram.dismiss")).toHaveLength(1);
    expect(view.result.current.busy).toBe(true);

    await release(gate);
    await advance(1);

    expect(view.result.current.busy).toBe(false);
    expect(view.result.current.standing).toEqual({ kind: "none" });
    expect(view.result.current.code).toBeNull();
    expect(opsOf(server, "telegram.cancel").map(({ write }) => write)).toEqual([
      { ...BOT, setupId: LATE_SETUP_ID },
    ]);
  });

  it("does not hold back another bot's own claim", async () => {
    const { server, gate, view } = await endedWhileRenewed();
    view.rerender({ ...EDITOR, bot: OTHER_BOT });
    await advance(1);

    const pressed = pressAgain(view.result);
    await advance(1);

    expect(
      opsOf(server, "telegram.claim").map(({ write }) => write.botChatId),
    ).toEqual([BOT.botChatId, BOT.botChatId, OTHER_BOT.botChatId]);
    await release(gate);
    expect((await pressed)?.url).toBe(telegramCodeUrl(3));
  });
});

describe("the picture a code's Telegram bot is made with", () => {
  const LOOK = savedChatAppearance(BOT.botChatId, null);

  /** The bot's task is open, and its record shows `LOOK`. */
  function openTask(): void {
    warmEpic(BOT.taskId, [chatProjection(BOT.botChatId, { appearance: LOOK })]);
  }

  /** The claims and the picture requests, in the order they were sent. */
  function setupOps(server: Server): string[] {
    return server.requests
      .map((request) => request.op)
      .filter((op) => op === "telegram.claim" || op.startsWith("picture."));
  }

  it("is not sent again when the stored one shows the look, nor for a renewal", async () => {
    openTask();
    const server = createTelegramServer({
      picture: storedPicture(await botPictureSourceOf(LOOK)),
    });
    const { result } = await mountRead(server, EDITOR);

    await act(async () => {
      await result.current.openCode();
    });
    expect(setupOps(server)).toEqual(["picture.get", "telegram.claim"]);

    act(() => result.current.renewCode());
    await waitFor(() =>
      expect(result.current.code?.url).toBe(telegramCodeUrl(2)),
    );
    expect(setupOps(server)).toEqual([
      "picture.get",
      "telegram.claim",
      "telegram.claim",
    ]);
  });

  it("is not sent, and the code still comes, while the bot's task is not open", async () => {
    const server = createTelegramServer({});
    const { result } = await mountRead(server, EDITOR);

    await act(async () => {
      await result.current.openCode();
    });

    expect(setupOps(server)).toEqual(["telegram.claim"]);
    expect(result.current.code?.url).toBe(telegramCodeUrl(1));
  });

  it("sends no claim once Cancel was pressed while it was on its way", async () => {
    openTask();
    const gate = Promise.withResolvers<void>();
    const server = createTelegramServer({ pictureStageGate: gate.promise });
    const { result } = await mountRead(server, EDITOR);
    const pressed = Promise.withResolvers<TelegramCode | null>();
    act(() => {
      pressed.resolve(result.current.openCode());
    });
    await waitFor(() => expect(opsOf(server, "picture.stage")).toHaveLength(1));

    act(() => result.current.cancel());
    expect(result.current.standing).toEqual({ kind: "none" });
    await release(gate);

    await act(async () => {
      expect(await pressed.promise).toBeNull();
    });
    expect(setupOps(server)).toEqual(["picture.get", "picture.stage"]);
    expect(result.current.standing).toEqual({ kind: "none" });
  });
});

interface WriteRow {
  readonly name: string;
  readonly before: TelegramChannelResponse;
  readonly press: (telegram: BotTelegram) => void;
  readonly request: BotConnectorSettingsRequest;
  /** What shows while the answer is on its way. */
  readonly shows: (telegram: BotTelegram) => void;
  readonly failed: string;
}

function standsAs(kind: TelegramStanding["kind"]) {
  return (telegram: BotTelegram) => expect(telegram.standing?.kind).toBe(kind);
}

const INSTALL = { ...BOT, installKey: TELEGRAM_INSTALL_KEY };
const SETUP = { ...BOT, setupId: TELEGRAM_SETUP_ID };

const WRITES: readonly WriteRow[] = [
  {
    name: "Finish",
    before: UNFINISHED,
    press: (telegram) => telegram.finish(),
    request: { op: "telegram.finish", write: SETUP },
    shows: (telegram) => expect(telegram.finishing).toBe(true),
    failed: "Couldn’t connect. Try again.",
  },
  {
    name: "Dismiss of a code that ran out",
    before: RAN_OUT,
    press: (telegram) => telegram.dismiss(),
    request: { op: "telegram.dismiss", write: SETUP },
    shows: standsAs("none"),
    failed: "Couldn’t dismiss. Try again.",
  },
  {
    name: "Dismiss of an unfinished bot",
    before: UNFINISHED,
    press: (telegram) => telegram.dismiss(),
    request: { op: "telegram.dismiss", write: SETUP },
    shows: standsAs("none"),
    failed: "Couldn’t dismiss. Try again.",
  },
  {
    name: "Dismiss of a deleted bot",
    before: GONE,
    press: (telegram) => telegram.dismiss(),
    request: { op: "telegram.dismiss", write: INSTALL },
    shows: standsAs("none"),
    failed: "Couldn’t dismiss. Try again.",
  },
  {
    name: "the switch",
    before: CONNECTED,
    press: (telegram) => telegram.setEnabled(false),
    request: {
      op: "channels.update",
      write: { ...INSTALL, provider: "telegram", enabled: false },
    },
    shows: (telegram) =>
      expect(telegram.standing).toMatchObject({ enabled: false }),
    failed: "Couldn’t turn Telegram off. Try again.",
  },
  {
    name: "Turn on for groups",
    before: CANNOT_READ,
    press: (telegram) => telegram.enableGroups(),
    request: { op: "telegram.enable-groups", write: INSTALL },
    shows: (telegram) => expect(telegram.notices).toEqual([]),
    failed: "Couldn’t turn it on. Try again.",
  },
  {
    name: "Remove",
    before: CONNECTED,
    press: (telegram) => telegram.remove(),
    request: {
      op: "telegram.remove",
      write: { ...BOT, connectionId: TELEGRAM_CONNECTION_ID },
    },
    shows: standsAs("none"),
    failed: "Couldn’t remove Telegram. Try again.",
  },
];

describe("writes", () => {
  it.each(WRITES)(
    "shows $name before the answer, and puts it back with a toast when it fails",
    async (row) => {
      const gate = Promise.withResolvers<void>();
      const server = createTelegramServer({
        telegram: row.before,
        telegramWriteGate: gate.promise,
        telegramWriteFailure: { kind: "unavailable" },
        channelUpdateGate: gate.promise,
        channelUpdateFailure: { kind: "unavailable" },
      });
      const error = vi.spyOn(toast, "error");
      const { result } = await mountRead(server, EDITOR);
      await idle();
      const stood = result.current.standing;

      act(() => row.press(result.current));
      await waitFor(() => expect(writesOf(server)).toEqual([row.request]));
      row.shows(result.current);

      await release(gate);
      await waitFor(() => expect(error).toHaveBeenCalledWith(row.failed));
      await idle();
      expect(result.current.standing).toEqual(stood);
      expect(result.current.notices).toEqual(row.before.notices);
      expect(result.current.finishing).toBe(false);
    },
  );

  it("reads Telegram again after a Finish that was refused", async () => {
    const server = createTelegramServer({
      telegram: UNFINISHED,
      telegramWriteFailure: { kind: "unavailable" },
    });
    const { result } = await mountRead(server, EDITOR);
    await idle();
    server.state.telegram = telegramRead({ kind: "none" });

    act(() => result.current.finish());

    await waitFor(() =>
      expect(result.current.standing).toEqual({ kind: "none" }),
    );
  });

  it("leaves a connection that replaced the one Remove named, and informs the user", async () => {
    const server = createTelegramServer({ telegram: CONNECTED });
    const info = vi.spyOn(toast, "info");
    const error = vi.spyOn(toast, "error");
    const { result } = await mountRead(server, EDITOR);
    await idle();
    const replaced = telegramRead(
      telegramConnected({
        connectionId: "66666666-6666-4666-8666-666666666666",
        username: "other_bot",
      }),
    );
    server.state.telegram = replaced;

    act(() => result.current.remove());
    await waitFor(() =>
      expect(result.current.standing).toEqual(replaced.state),
    );
    await idle();

    expect(opsOf(server, "telegram.remove")).toHaveLength(1);
    expect(info).toHaveBeenCalledWith("Another Telegram bot is connected now.");
    expect(error).not.toHaveBeenCalled();
    expect(server.state.telegram).toEqual(replaced);
  });

  it("marks Remove pending while queued behind setEnabled and skips telegram.get before Remove runs", async () => {
    const switchGate = Promise.withResolvers<void>();
    const removeGate = Promise.withResolvers<void>();
    const server = createTelegramServer({
      telegram: CONNECTED,
      channelUpdateGate: switchGate.promise,
      telegramWriteGate: removeGate.promise,
    });
    const { result } = await mountRead(server, EDITOR);
    await idle();

    act(() => result.current.setEnabled(false));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    expect(result.current.removing).toBe(false);

    act(() => result.current.remove());
    expect(result.current.removing).toBe(true);
    expect(opsOf(server, "telegram.remove")).toEqual([]);
    const beforeRelease = server.requests.length;

    await release(switchGate);
    await waitFor(() =>
      expect(opsOf(server, "telegram.remove")).toHaveLength(1),
    );
    expect(result.current.removing).toBe(false);

    const opsBetween = server.requests
      .slice(beforeRelease)
      .map((request) => request.op);
    const removeIndex = opsBetween.indexOf("telegram.remove");
    expect(removeIndex).toBeGreaterThanOrEqual(0);
    expect(opsBetween.slice(0, removeIndex)).not.toContain("telegram.get");

    await release(removeGate);
    await idle();
  });

  it("captures the bot at confirm time when switched to another bot while Remove waits behind setEnabled", async () => {
    const switchGate = Promise.withResolvers<void>();
    const server = createTelegramServer({
      telegram: CONNECTED,
      channelUpdateGate: switchGate.promise,
    });
    const view = await mountRead(server, EDITOR);
    await idle();

    act(() => view.result.current.setEnabled(false));
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    act(() => view.result.current.remove());
    expect(view.result.current.removing).toBe(true);

    view.rerender({ ...EDITOR, bot: OTHER_BOT });
    expect(view.result.current.removing).toBe(false);

    await release(switchGate);
    await waitFor(() =>
      expect(opsOf(server, "telegram.remove")).toHaveLength(1),
    );
    await idle();

    expect(opsOf(server, "telegram.remove").map((op) => op.write)).toEqual([
      { ...BOT, connectionId: TELEGRAM_CONNECTION_ID },
    ]);
  });

  it.each([
    ["no_app", { kind: "unavailable" }],
    ["no_code", { kind: "unavailable" }],
    ["limit", { kind: "telegram_limit", count: 20 }],
  ] as const)(
    "dismisses this window's own %s without a request",
    async (kind, failure) => {
      const server = createTelegramServer({ telegramClaimFailure: failure });
      const { result } = await mountRead(server, EDITOR);
      await act(async () => {
        if (kind === "no_app") result.current.needApp();
        else await result.current.openCode();
      });
      expect(result.current.standing?.kind).toBe(kind);
      const sent = writesOf(server).length;

      act(() => result.current.dismiss());

      expect(result.current.standing).toEqual({ kind: "none" });
      expect(writesOf(server)).toHaveLength(sent);
    },
  );

  it.each([
    ["a connected bot", CONNECTED],
    ["an unfinished one", UNFINISHED],
    ["one that waits", WAITING],
  ])("sends nothing without edit access for %s", async (_name, telegram) => {
    const server = createTelegramServer({ telegram });
    const { result } = await mountRead(server, {
      ...EDITOR,
      canEdit: false,
    });

    await act(async () => {
      const current = result.current;
      await current.openCode();
      await current.tryAnyway();
      current.renewCode();
      current.cancel();
      current.finish();
      current.dismiss();
      current.setEnabled(false);
      current.enableGroups();
      current.remove();
    });
    await idle();

    expect(writesOf(server)).toEqual([]);
  });
});
