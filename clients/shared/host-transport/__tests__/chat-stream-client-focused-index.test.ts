import { describe, expect, it } from "vitest";
import type { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { IStreamClient } from "../i-stream-client";
import {
  ChatStreamClient,
  type ChatFocusedIndexAsk,
} from "../chat-stream-client";
import {
  IDS,
  StubStreamSession,
  noopCallbacks,
} from "./chat-stream-client-test-support";

const ASK: ChatFocusedIndexAsk = { ruleVersion: 1 };

/** The open request a chat whose reader answers `ask` sends at `version`. */
function openRequestAt(
  version: SchemaVersion,
  ask: ChatFocusedIndexAsk | null,
): unknown {
  let params: unknown = null;
  const session = new StubStreamSession(version);
  const wsStreamClient: IStreamClient<typeof hostStreamRpcRegistry> = {
    subscribe: () => session,
    subscribeWithParamsProvider: (_method, provider) => {
      params = provider(version);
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
    callbacks: noopCallbacks({ readFocusedIndex: () => ask }),
  });
  client.close();
  return params;
}

describe("ChatStreamClient Focused index ask (chat.subscribe@1.70)", () => {
  it("carries the ask at 1.70", () => {
    expect(openRequestAt({ major: 1, minor: 70 }, ASK)).toMatchObject({
      focused: ASK,
    });
  });

  it("leaves it out below 1.70", () => {
    expect(openRequestAt({ major: 1, minor: 69 }, ASK)).not.toHaveProperty(
      "focused",
    );
  });

  it("leaves it out when the chat asks for the full index", () => {
    expect(openRequestAt({ major: 1, minor: 70 }, null)).not.toHaveProperty(
      "focused",
    );
  });

  it.each([
    [69, false],
    [70, true],
  ])("says at 1.%i that the ask is supported: %s", (minor, supported) => {
    const session = new StubStreamSession({ major: 1, minor });
    const client = new ChatStreamClient({
      wsStreamClient: {
        subscribe: () => session,
        subscribeWithParamsProvider: () => session,
        getMethodSchemaVersion: () => ({ major: 1, minor }),
      },
      ...IDS,
      expected: null,
      expectationChecked: false,
      onExpectationChecked: () => undefined,
      callbacks: noopCallbacks({}),
    });
    expect(client.focusedIndexProtocolSupported()).toBe(supported);
    client.close();
  });
});
