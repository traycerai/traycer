import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { mascotPng } from "@/lib/task-bots/mascot-png";
import { PLAIN_LOOK } from "@/components/task-bots/__tests__/chat-mark-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  BOT,
  LATER,
  STAMP,
  createServer,
  opsOf,
  signIn,
  signOut,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  sendBotPicture,
  type SavedBotLook,
} from "@/hooks/bot-connectors/bot-picture-upload";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  chatMascot,
  inkedMascot,
  savedChatAppearance,
} from "@/lib/task-bots/mascot-mark";

const BLUE = savedLook("#6aa7f5");
const AMBER = savedLook("#e3ad55");

function savedLook(color: string): SavedBotLook {
  const appearance = {
    ...savedChatAppearance(BOT.botChatId, null),
    color,
  };
  return { appearance };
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
  const before = opsOf(server, "picture.update").length;
  await vi.waitFor(() => {
    expect(opsOf(server, "picture.update")).toHaveLength(before + 1);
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

/** The bot's record, with its task open, comes to show `saved`. */
function record(saved: SavedBotLook): void {
  const chat = chatProjection(BOT.botChatId, {
    appearance: saved.appearance ?? undefined,
  });
  const open = __getOpenEpicRegistryForTests().peek(BOT.taskId);
  if (open === null) {
    warmEpic(BOT.taskId, [chat]);
    return;
  }
  open.store.setState({
    chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  signIn("user-1");
});

afterEach(() => {
  coolAllEpics();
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

  it("does not replace the stored picture after an earlier naming answered since", async () => {
    const server = createServer({});
    const earlier = await abandon(server, BLUE);
    await send(server, AMBER);
    const later = await abandon(server, BLUE);
    await earlier.land();

    await send(server, AMBER);
    await later.land();

    expect(server.state.picture.source).toBe(
      await botPictureSourceOf(AMBER.appearance),
    );
  });
});

it("draws the assistant task's bot, with no saved look, plain in a grey", async () => {
  const server = createServer({});
  const viewer = viewerOf(server);
  const bot = { ...BOT, taskId: assistantTaskIdFor("user-1") };

  const saved = { appearance: null };
  await sendBotPicture({ viewer, bot, saved, wanted: () => true });

  const plain = chatMascot(BOT.botChatId, PLAIN_LOOK);
  expect(opsOf(server, "picture.stage")[0].upload.pngBase64).toBe(
    encodeBase64(mascotPng(inkedMascot(plain, "#9a9a9a"))),
  );
});

it("sends a picture that lost to newer settings once more, and no more than that, while the record still shows the look before", async () => {
  record(AMBER);
  const server = createServer({ pictureUpdateFailure: { kind: "stale" } });

  await send(server, BLUE);

  expect(opsOf(server, "picture.update")).toHaveLength(2);
});

it("leaves the picture of a look another window saved while this one's was sent", async () => {
  record(BLUE);
  const amber = await botPictureSourceOf(AMBER.appearance);
  const server = createServer({});
  server.state.onPictureStaged = () => {
    record(AMBER);
    server.state.picture = {
      pictureId: "picture-other-window",
      pictureUrl: "https://pictures.example.test/picture-other-window",
      source: amber,
      updatedAt: LATER,
    };
  };

  await send(server, BLUE);

  expect(opsOf(server, "picture.stage")).toHaveLength(1);
  expect(server.state.picture.source).toBe(amber);
});
