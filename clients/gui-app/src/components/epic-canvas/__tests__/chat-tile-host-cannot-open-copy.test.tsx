import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  hostDirectoryTestState,
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  SAVED_CREATOR_USER_ID,
} from "./chat-tile-evicted-send-mock-state";
import {
  teardownEvictedSendFixture,
  resetEvictedSendFixture,
  settleEvictedSendHostTier,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  openStream,
  putInComposer,
  sendFramesOf,
  snapshotMessages,
  streams,
  textOnlyDraftOf,
  HOSTS,
  SANDBOXES,
  runsOn,
  justWoke,
  mountRefused,
} from "./chat-tile-evicted-send-support";

/**
 * The cloud's copy of a chat whose running host says it cannot open it now,
 * through the real tile: its sentence, its message box and the host's copy
 * taking over. `streams[0]` is the session with the host and `streams[1]` the
 * cloud's.
 */

const OWN_COMPUTER = "own-computer";
const HOST_ONLY_TEXT = "Only the host has this";
const CLOSED_BOX = /can't open this bot right now/;

beforeAll(settleEvictedSendHostTier);

beforeEach(() => {
  resetEvictedSendFixture();
  hostDirectoryTestState.listAnswers = true;
});

afterEach(teardownEvictedSendFixture);

describe("a chat its running host cannot open now", () => {
  it.each(HOSTS)(
    "is shown from the cloud with its box closed, the reason and Retry, on $host",
    async (hostCase) => {
      runsOn(hostCase);
      await mountRefused(hostCase.source, OWN_COMPUTER);

      const name = MOCK_HOST_DIRECTORY.findById(HOST_ID)?.label;
      expect(
        screen.getByText(
          `${name} can't open this bot right now — showing the last published copy. Traycer keeps trying.`,
        ),
      ).not.toBeNull();
      expect(screen.queryByTestId("composer-editor")).toBeNull();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(screen.getByRole("button", { name: "Retry" })).not.toBeNull();
    },
  );

  it("names the computer the app works from as this device", async () => {
    await mountRefused(TEAM_CREATOR_CHAT_SOURCE, null);

    expect(
      screen.getByText(
        "This device can't open this bot right now — showing the last published copy. Traycer keeps trying.",
      ),
    ).not.toBeNull();
  });

  it.each(HOSTS)(
    "is shown from its host with its box open once the host delivers it, on $host",
    async (hostCase) => {
      const { source } = hostCase;
      runsOn(hostCase);
      await mountRefused(source, null);

      snapshotMessages.push({
        role: "user",
        messageId: "message-host-only",
        sender: { type: "user", userId: SAVED_CREATOR_USER_ID },
        message: {
          kind: "user",
          content: textOnlyDraftOf(HOST_ONLY_TEXT),
          browserAnnotations: [],
        },
        timestamp: 2,
        sessionAnchor: null,
      });
      openStream(
        streams[0],
        { role: "owner", ownerUserId: source.ownerUserId, canAct: true },
        undefined,
        source.ownerUserId,
      );

      expect(await screen.findByText(HOST_ONLY_TEXT)).not.toBeNull();
      expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
      expect(screen.queryByText(CLOSED_BOX)).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );

  it.each(SANDBOXES)(
    "keeps its box, with Send off, while $host has just woken",
    async (hostCase) => {
      runsOn(hostCase);
      justWoke();
      await mountRefused(hostCase.source, null);
      putInComposer(FIRST_TEXT);
      await settleLegendList();

      expect(screen.queryByText(CLOSED_BOX)).toBeNull();
      expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
      expect(
        screen
          .getByRole("button", { name: "Send" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(streams.flatMap(sendFramesOf)).toEqual([]);
    },
  );
});
