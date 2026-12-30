import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  hostDirectoryTestState,
  HOST_ID,
  MOCK_HOST_DIRECTORY,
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
  HOSTS,
  HOST_ONLY_MESSAGE,
  HOST_ONLY_TEXT,
  SANDBOXES,
  runsOn,
  justWoke,
  mountRefused,
  mountAskingItsHost,
  POOL_VIEWER_ACCESS,
  refuseForNow,
} from "./chat-tile-evicted-send-support";

/**
 * The cloud's copy of a chat whose running host says it cannot open it now,
 * through the real tile: its sentence, its message box and the host's copy
 * taking over. `streams[0]` is the session with the host and `streams[1]` the
 * cloud's.
 */

const OWN_COMPUTER = "own-computer";
const CLOSED_BOX = /can't open this bot right now/;

/** The host closes the chat for good, with `code`. */
function closeForGoodWith(
  stream: (typeof streams)[number],
  code: string,
): void {
  act(() => {
    stream.callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        details: {
          code,
          reason: `${code}: test host close`,
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
        },
        signInVerdict: null,
      },
      null,
      null,
    );
  });
}

/** What the tile reads and offers, without the loading spinner's frames. */
function screenNow(): {
  readonly text: string;
  readonly buttons: readonly string[];
  readonly boxes: number;
} {
  return {
    text: document.body.textContent.replace(/[\u2800-\u28ff]/g, ""),
    buttons: screen
      .queryAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent),
    boxes: screen.queryAllByTestId("composer-editor").length,
  };
}

/**
 * The app's list of computers, which a case can make unreadable and readable
 * again. Call before the tile mounts.
 */
function hostListThatCanFail(): (failed: boolean) => Promise<void> {
  const listeners = new Set<() => void>();
  let failed = false;
  const failure = vi
    .spyOn(MOCK_HOST_DIRECTORY, "hasFailedDiscovery")
    .mockImplementation(() => failed);
  const changes = vi
    .spyOn(MOCK_HOST_DIRECTORY, "onChange")
    .mockImplementation((...args: Array<unknown>) => {
      const listener = args[0] as () => void;
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    });
  onTestFinished(() => {
    failure.mockRestore();
    changes.mockRestore();
  });
  return async (next) => {
    act(() => {
      failed = next;
      for (const listener of [...listeners]) listener();
    });
    await settleLegendList();
  };
}

beforeAll(settleEvictedSendHostTier);

beforeEach(() => {
  resetEvictedSendFixture();
  hostDirectoryTestState.listAnswers = true;
});

afterEach(teardownEvictedSendFixture);

describe("a chat its running host cannot open now", () => {
  it.each(HOSTS)(
    "is shown from the cloud with its box closed, the reason and Retry, on a $host",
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
    "is shown from its host with its box open once the host delivers it, on a $host",
    async (hostCase) => {
      const { source } = hostCase;
      runsOn(hostCase);
      await mountRefused(source, null);

      snapshotMessages.push(HOST_ONLY_MESSAGE);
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
    "keeps its box, with Send off and the line that says why, while a $host has just woken",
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
      expect(screen.getAllByText(/^Connecting to /)).toHaveLength(1);
      expect(streams.flatMap(sendFramesOf)).toEqual([]);
    },
  );

  it.each(SANDBOXES)(
    "keeps its box for a word being composed when a $host that has just woken delivers the chat",
    async (hostCase) => {
      const { source } = hostCase;
      runsOn(hostCase);
      justWoke();
      await mountRefused(source, null);
      const editor = screen.getByTestId("composer-editor");
      const paragraph = editor.querySelector("p");
      if (paragraph === null) throw new Error("expected the editor paragraph");
      fireEvent.compositionStart(editor);
      paragraph.appendChild(document.createTextNode("composedword"));

      snapshotMessages.push(HOST_ONLY_MESSAGE);
      openStream(
        streams[0],
        { role: "owner", ownerUserId: source.ownerUserId, canAct: true },
        undefined,
        source.ownerUserId,
      );
      await settleLegendList();

      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(screen.queryByText(HOST_ONLY_TEXT)).toBeNull();

      fireEvent.compositionEnd(editor);

      expect(await screen.findByText(HOST_ONLY_TEXT)).not.toBeNull();
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "composedword",
      );
      expect(screen.queryByText(/^Connecting to /)).toBeNull();
    },
  );

  it.each(["CHAT_STORE_UNUSABLE", "CHAT_SET_ASIDE", "CHAT_NOT_VISIBLE"])(
    "gives the tile back to the host's own screen when the host then closes it for good with %s",
    async (code) => {
      await mountAskingItsHost(TEAM_CREATOR_CHAT_SOURCE, null);
      closeForGoodWith(streams[0], code);
      await settleLegendList();
      const neverRefused = screenNow();
      teardownEvictedSendFixture();
      resetEvictedSendFixture();
      hostDirectoryTestState.listAnswers = true;

      await mountRefused(TEAM_CREATOR_CHAT_SOURCE, null);
      expect(screen.getByText(CLOSED_BOX)).not.toBeNull();
      closeForGoodWith(streams[0], code);
      await settleLegendList();

      expect(screen.queryByText(CLOSED_BOX)).toBeNull();
      expect(screenNow()).toEqual(neverRefused);
    },
  );

  it("stays with the host when the person presses Try again on its final screen, until it refuses for now again", async () => {
    await mountRefused(TEAM_CREATOR_CHAT_SOURCE, null);
    closeForGoodWith(streams[0], "CHAT_STORE_UNUSABLE");
    await settleLegendList();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settleLegendList();

    expect(streams).toHaveLength(3);
    expect(screen.queryByText("An earlier message")).toBeNull();
    expect(screen.queryByText(CLOSED_BOX)).toBeNull();
    expect(document.body.textContent).not.toContain(
      "Connecting to Traycer cloud",
    );

    refuseForNow(streams[2], "CHAT_OPEN_FAILED");
    await waitFor(() => expect(streams).toHaveLength(4));
    openStream(
      streams[3],
      {
        ...POOL_VIEWER_ACCESS,
        ownerUserId: TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
      },
      undefined,
      TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
    );
    await settleLegendList();

    expect(screen.getByText("An earlier message")).not.toBeNull();
    expect(screen.getByText(CLOSED_BOX)).not.toBeNull();
  });

  it("keeps the copy and its sentence while the list of computers cannot be read", async () => {
    const listFails = hostListThatCanFail();
    await mountRefused(TEAM_CREATOR_CHAT_SOURCE, null);
    const before = screenNow();
    const opens = streams.length;

    await listFails(true);

    expect(screen.getByText("An earlier message")).not.toBeNull();
    expect(screen.getByText(CLOSED_BOX)).not.toBeNull();
    expect(document.body.textContent).not.toContain(
      "Connecting to Traycer cloud",
    );
    expect(document.body.textContent).not.toContain("no longer on this host");
    expect(streams).toHaveLength(opens);

    await listFails(false);

    expect(screenNow()).toEqual(before);
    expect(streams).toHaveLength(opens);
  });

  it("keeps the host's final screen while the list of computers cannot be read, and after", async () => {
    const listFails = hostListThatCanFail();
    await mountRefused(TEAM_CREATOR_CHAT_SOURCE, null);
    closeForGoodWith(streams[0], "CHAT_STORE_UNUSABLE");
    await settleLegendList();
    const closed = screenNow();
    expect(screen.queryByText("An earlier message")).toBeNull();

    await listFails(true);
    expect(screenNow()).toEqual(closed);

    await listFails(false);
    expect(screenNow()).toEqual(closed);
  });
});
