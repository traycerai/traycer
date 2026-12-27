import { act, screen, waitFor } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT,
  createServer,
  EDITABLE,
  GITLAB_CONNECTION,
  mount,
  NOT_CONNECTED_SLACK,
  opsOf,
  STAMP,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { chatMascot, savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";
import { setupBotChannelsHooks } from "../../__tests__/bot-channels-support";
import { GITLAB_EVENTS } from "./gitlab-test-support";

setupBotChannelsHooks();

const LOOK = {
  ...savedChatAppearance(BOT.botChatId, null),
  color: "#6aa7f5",
};

beforeEach(() => {
  warmEpic(BOT.taskId, [chatProjection(BOT.botChatId, { appearance: LOOK })]);
});

afterEach(() => {
  coolAllEpics();
});

function server(init: Partial<Server["state"]>): Server {
  return createServer({
    channels: [NOT_CONNECTED_SLACK],
    descriptors: [GITLAB_EVENTS],
    gitlab: { connection: GITLAB_CONNECTION, bot: null },
    ...init,
  });
}

async function pressAdd(gitlab: Server, user: UserEvent): Promise<void> {
  mount(gitlab, { ...EDITABLE, pictureRoutes: true });
  await user.click(
    await screen.findByRole("button", { name: "Add to GitLab" }),
  );
}

function pictureAndAdd(gitlab: Server): string[] {
  return gitlab.requests
    .map(({ op }) => op)
    .filter((op) => op.startsWith("picture.") || op === "gitlab.add");
}

describe("the picture of a bot being added to GitLab", () => {
  it("is stored, drawn from its saved look, before the bot is added", async () => {
    const gitlab = server({});

    await pressAdd(gitlab, userEvent.setup());

    await screen.findByText("Adding to GitLab");
    await waitFor(() => expect(opsOf(gitlab, "gitlab.add")).toHaveLength(1));
    expect(pictureAndAdd(gitlab)).toEqual([
      "picture.get",
      "picture.stage",
      "picture.update",
      "gitlab.add",
    ]);
    expect(opsOf(gitlab, "picture.stage")).toEqual([
      {
        op: "picture.stage",
        upload: {
          ...BOT,
          pngBase64: encodeBase64(mascotPng(chatMascot(BOT.botChatId, LOOK))),
          expectedUpdatedAt: STAMP,
          source: await botPictureSourceOf(LOOK),
        },
      },
    ]);
    expect(gitlab.state.picture.pictureId).toBe("picture-1");
  });

  it.each<[string, Partial<Server["state"]>]>([
    ["cannot be read", { pictureFailure: { kind: "unavailable" } }],
    ["cannot be uploaded", { pictureStageFailure: { kind: "unavailable" } }],
    ["cannot be named", { pictureUpdateFailure: { kind: "unavailable" } }],
  ])("does not stop the add, or show, when it %s", async (_name, failing) => {
    const gitlab = server(failing);

    await pressAdd(gitlab, userEvent.setup());

    await waitFor(() => expect(gitlab.state.gitlab?.bot).not.toBeNull());
    expect(await screen.findByText("Adding to GitLab")).toBeTruthy();
    expect(screen.queryByText("Couldn't add to GitLab")).toBeNull();
    expect(gitlab.state.picture.pictureId).toBeNull();
  });

  it("holds the add back for ten seconds at most", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const gitlab = server({ pictureStageGate: new Promise(() => undefined) });
    await pressAdd(
      gitlab,
      userEvent.setup({ advanceTimers: vi.advanceTimersByTime }),
    );
    await waitFor(() => expect(opsOf(gitlab, "picture.stage")).toHaveLength(1));

    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(opsOf(gitlab, "gitlab.add")).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(5_000));

    await waitFor(() => expect(opsOf(gitlab, "gitlab.add")).toHaveLength(1));
  });

  it("does not stop the add when the token is replaced meanwhile", async () => {
    const gitlab = server({});
    const { client } = gitlab;
    gitlab.state.onPictureStaged = () => {
      const before = client.signIn();
      if (before === null) throw new Error("not signed in");
      vi.spyOn(client, "signIn").mockReturnValue({
        ...before,
        credential: before.credential + 1,
      });
    };

    await pressAdd(gitlab, userEvent.setup());

    await waitFor(() => expect(gitlab.state.gitlab?.bot).not.toBeNull());
  });
});
