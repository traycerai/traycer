import { describe, expect, it } from "vitest";
import {
  chatSubscribeV170,
  chatSubscribeV171,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  assistantRow,
  rangeFrame,
  transcripts,
} from "./chat-subscribe-frame-fixtures";
import {
  APPROVAL_BLOCK,
  liveSnapshot,
  STAMPS,
} from "./outside-conversations-fixtures";

const V170 = { major: 1, minor: 70 } as const;
const V171 = { major: 1, minor: 71 } as const;
const STAMPED = { ...APPROVAL_BLOCK, connectorLine: STAMPS.connectorLine };

const STAMPED_EVENT: ProjectedChatSubscribeServerFrame = {
  kind: "blockDelta",
  hasBinaryPayload: false,
  epicId: "e",
  chatId: "c",
  event: {
    type: "connector_line.stamped",
    blockId: APPROVAL_BLOCK.blockId,
    timestamp: 6,
    blockType: "approval",
    connectorLine: STAMPS.connectorLine,
  },
};

describe("chat.subscribe@1.71: the connector line on an approval", () => {
  it.each([
    { where: "a snapshot's tail", frameOf: liveSnapshot },
    { where: "a range answer", frameOf: rangeFrame },
  ])("is stripped from $where for 1.70 and kept on 1.71", ({ frameOf }) => {
    const frame = frameOf(assistantRow([STAMPED]));

    const older = projectChatServerFrameForVersion(frame, V170);
    expect(transcripts(older)).toStrictEqual([[APPROVAL_BLOCK]]);
    expect(chatSubscribeV170.serverFrameSchema.safeParse(older).success).toBe(
      true,
    );

    expect(
      transcripts(
        chatSubscribeV171.serverFrameSchema.parse(
          projectChatServerFrameForVersion(frame, V171),
        ),
      ),
    ).toMatchObject([[STAMPED]]);
  });

  it("is stamped later by an event that 1.71 carries and 1.70 can't be sent", () => {
    expect(
      chatSubscribeV171.serverFrameSchema.parse(
        projectChatServerFrameForVersion(STAMPED_EVENT, V171),
      ),
    ).toEqual(STAMPED_EVENT);
    expect(() => projectChatServerFrameForVersion(STAMPED_EVENT, V170)).toThrow(
      "connector_line.stamped requires chat.subscribe@1.71",
    );
  });

  it("costs only itself when it can't be read", () => {
    const [blocks] = transcripts(
      chatSubscribeV171.serverFrameSchema.parse(
        rangeFrame(
          assistantRow([
            {
              ...APPROVAL_BLOCK,
              connectorLine: { kind: "pinned", provider: "slack" },
            },
          ]),
        ),
      ),
    );

    expect(blocks).toStrictEqual([
      { ...APPROVAL_BLOCK, connectorLine: undefined },
    ]);
  });
});
