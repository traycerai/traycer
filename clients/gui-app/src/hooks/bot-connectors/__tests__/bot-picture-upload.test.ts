import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  BOT,
  STAMP,
  createServer,
  opsOf,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  sendBotPicture,
  type SavedBotLook,
} from "@/hooks/bot-connectors/bot-picture-upload";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { chatMascot, savedChatAppearance } from "@/lib/task-bots/mascot-mark";

const BLUE = savedLook("#6aa7f5");
const AMBER = savedLook("#e3ad55");

let queryClient: QueryClient;

function savedLook(color: string): SavedBotLook {
  const appearance = {
    ...savedChatAppearance(BOT.botChatId, null),
    color,
  };
  return { appearance, look: chatMascot(BOT.botChatId, appearance) };
}

function viewerOf(server: Server) {
  return {
    client: server.client,
    userId: "user-1",
    signIn: server.client.signIn(),
    ready: true,
  };
}

function send(server: Server, saved: SavedBotLook): Promise<void> {
  return sendBotPicture({
    queryClient,
    viewer: viewerOf(server),
    bot: BOT,
    saved,
    wanted: () => true,
  });
}

/** Sends `saved` and gives up on its naming, which the server lands on `land`. */
async function abandon(
  server: Server,
  saved: SavedBotLook,
): Promise<{ readonly land: () => Promise<void> }> {
  const gate = Promise.withResolvers<void>();
  server.state.pictureUpdateGate = gate.promise;
  const sent = send(server, saved);
  await vi.waitFor(() => {
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });
  await vi.advanceTimersByTimeAsync(10_000);
  await sent;
  server.state.pictureUpdateGate = null;
  return {
    land: async () => {
      gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = new QueryClient({
    defaultOptions: { queries: { queryKeyHashFn: hashAppQueryKey } },
  });
  signIn("user-1");
});

afterEach(() => {
  queryClient.clear();
  signOut();
  vi.useRealTimers();
});

describe("a naming that lands after its Save went on without it", () => {
  it("does not replace the picture of a look saved since", async () => {
    const server = createServer({});
    const { land } = await abandon(server, BLUE);

    await send(server, AMBER);
    await land();

    expect(server.state.picture.source).toBe(
      await botPictureSourceOf(AMBER.appearance),
    );
  });

  it("gives way when it lands while a newer look's picture uploads: that one is sent again", async () => {
    const server = createServer({});
    const { land } = await abandon(server, BLUE);
    server.state.onPictureStaged = () => {
      server.state.onPictureStaged = null;
      void land();
    };

    await send(server, AMBER);

    expect(server.state.picture.source).toBe(
      await botPictureSourceOf(AMBER.appearance),
    );
  });

  it("does not replace the stored picture of a look the person went back to", async () => {
    const amber = await botPictureSourceOf(AMBER.appearance);
    const server = createServer({
      picture: {
        pictureId: "picture-stored",
        pictureUrl: "https://pictures.example.test/picture-stored",
        source: amber,
        updatedAt: STAMP,
      },
    });
    const { land } = await abandon(server, BLUE);

    await send(server, AMBER);
    await land();

    expect(server.state.picture.source).toBe(amber);
  });

  it("moves the version the shown audience is saved against", async () => {
    const server = createServer({});
    const key = botConnectorQueryKeys.audience(viewerOf(server), BOT);
    queryClient.setQueryData(key, server.state.audience);
    const { land } = await abandon(server, BLUE);

    await land();

    expect(server.state.audience.updatedAt).not.toBe(STAMP);
    expect(queryClient.getQueryData(key)).toEqual(server.state.audience);
  });
});

it("sends a picture that lost to newer settings once more, and no more than that", async () => {
  const server = createServer({ pictureUpdateFailure: { kind: "stale" } });

  await send(server, BLUE);

  expect(opsOf(server, "picture.update")).toHaveLength(2);
});
