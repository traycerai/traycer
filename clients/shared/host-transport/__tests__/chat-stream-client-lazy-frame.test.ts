import { expect, it } from "vitest";
import { lazySchemaStats } from "@traycer/protocol/framework/lazy-schema";
import { openChatSubscribeWindowedServerFrameSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import type { StreamFrameEnvelope } from "../i-stream-session";
import { ChatStreamClient } from "../chat-stream-client";
import {
  IDS,
  noopCallbacks,
  stubClientAtVersion,
} from "./chat-stream-client-test-support";

const VALID_PERSON_WRITE_FRAME: StreamFrameEnvelope = {
  kind: "personWriteChanged",
  hasBinaryPayload: false,
  ...IDS,
  chatKind: "agent",
  personWriteRefusal: null,
};

it("validates and delivers one known frame without materialising unrelated schemas", () => {
  // Warm just the frame we deliver and the discriminator for each option.
  // The first delivery should have no other frame's payload to build.
  const options = openChatSubscribeWindowedServerFrameSchema.options;
  const matchingOptions = options.filter(
    (option) =>
      option.shape.kind.safeParse(VALID_PERSON_WRITE_FRAME.kind).success,
  );

  const exactPersonWriteSchema = matchingOptions[0];
  if (exactPersonWriteSchema === undefined) {
    throw new Error("expected the personWriteChanged option");
  }
  expect(
    exactPersonWriteSchema.safeParse(VALID_PERSON_WRITE_FRAME).success,
  ).toBe(true);

  const { wsStreamClient, session } = stubClientAtVersion({
    major: 1,
    minor: 52,
  });
  const delivered: unknown[] = [];
  const client = new ChatStreamClient({
    wsStreamClient,
    epicId: IDS.epicId,
    chatId: IDS.chatId,
    expected: null,
    expectationChecked: false,
    onExpectationChecked: () => undefined,
    callbacks: noopCallbacks({
      onPersonWriteChanged: (frame) => delivered.push(frame),
    }),
  });

  try {
    const beforeFirstDelivery = lazySchemaStats().materialised;
    session.deliver(VALID_PERSON_WRITE_FRAME);
    expect(delivered).toEqual([VALID_PERSON_WRITE_FRAME]);
    expect(lazySchemaStats().materialised).toBe(beforeFirstDelivery);

    session.deliver({ ...VALID_PERSON_WRITE_FRAME, chatKind: "unsupported" });
    expect(delivered).toHaveLength(1);
  } finally {
    client.close();
  }
});
