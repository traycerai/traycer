import { describe, expect, it, vi } from "vitest";
import type { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { IStreamClient } from "../i-stream-client";
import {
  ChatStreamClient,
  type ChatOpeningTranscriptReader,
  type ChatStreamCallbacks,
} from "../chat-stream-client";
import {
  IDS,
  OPENING,
  StubStreamSession,
  noopCallbacks,
} from "./chat-stream-client-test-support";

/** `chat.subscribe@1.75`: the chat before its first snapshot. */

const V174: SchemaVersion = { major: 1, minor: 74 };
const V175: SchemaVersion = { major: 1, minor: 75 };

/** A client at `version`, and what each of its wire subscribes says. */
function openedAt(
  version: SchemaVersion,
  openingTranscript: ChatOpeningTranscriptReader | undefined,
  overrides: Partial<ChatStreamCallbacks>,
) {
  const session = new StubStreamSession(version);
  let subscribe = (): unknown => {
    throw new Error("the client never subscribed");
  };
  const wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry> = {
    subscribe: () => session,
    subscribeWithParamsProvider: (_method, provider) => {
      subscribe = () => provider(version);
      return session;
    },
    getMethodSchemaVersion: () => version,
  };
  const client = new ChatStreamClient({
    wsStreamClient,
    ...IDS,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks({
      ...overrides,
      ...(openingTranscript === undefined ? {} : { openingTranscript }),
    }),
  });
  return { client, session, subscribe };
}

describe("ChatStreamClient text before the first snapshot", () => {
  it("asks for it on every subscribe that finds the chat without its text", () => {
    const chat = { empty: true };
    const { client, subscribe } = openedAt(
      V175,
      {
        wanted: () => chat.empty,
        onFrame: () => undefined,
        onState: () => undefined,
      },
      {},
    );

    expect(subscribe()).toMatchObject({ openingTranscript: true });
    chat.empty = false;
    expect(subscribe()).not.toHaveProperty("openingTranscript");
    client.close();
  });

  it.each([
    [
      "on a line below 1.75",
      V174,
      {
        wanted: () => true,
        onFrame: () => undefined,
        onState: () => undefined,
      },
    ],
    ["for a chat that cannot draw it", V175, undefined],
  ])("does not ask %s", (_, version, reader) => {
    const { client, subscribe } = openedAt(version, reader, {});

    expect(subscribe()).not.toHaveProperty("openingTranscript");
    client.close();
  });

  it("hands the frame on as the text alone, never as a snapshot", () => {
    const onFrame = vi.fn();
    const onWindowedSnapshot = vi.fn();
    const { client, session } = openedAt(
      V175,
      { wanted: () => true, onFrame, onState: () => undefined },
      { onWindowedSnapshot },
    );

    session.deliver(OPENING);

    expect(onFrame).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ transcriptEpoch: 4, rowCount: 9 }),
    );
    expect(onWindowedSnapshot).not.toHaveBeenCalled();
    client.close();
  });
});
