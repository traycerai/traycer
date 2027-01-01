import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { projectChatClientFrameForVersion } from "../chat-frame-compat";
import {
  chatSubscribeClientFrameSchema,
  chatSubscribeV183,
  chatSubscribeV184,
} from "../subscribe";
import { typedSend } from "./chat-subscribe-frame-fixtures";

const line = hostStreamRpcRegistry["chat.subscribe"][1];
const V183 = { major: 1, minor: 83 } as const;
const V184 = { major: 1, minor: 84 } as const;

const { browserAnnotations: _none, ...edited } = typedSend;
const plainEdit = {
  ...edited,
  kind: "editUserMessage",
  targetMessageId: "message-0",
  revertFileChanges: false,
} as const;
const keepingEdit = { ...plainEdit, keptAnnotationIds: ["comment-1"] };

describe("chat.subscribe@1.84: an edit keeps its comments", () => {
  it("is the registered line, over 1.83's requests and server frames", () => {
    expect(line.versions[84].contract).toBe(chatSubscribeV184);
    expect(chatSubscribeV184.openRequestSchema).toBe(
      chatSubscribeV183.openRequestSchema,
    );
    expect(chatSubscribeV184.serverFrameSchema).toBe(
      chatSubscribeV183.serverFrameSchema,
    );
  });

  it("reads the kept ids on 1.84 and on no earlier line", () => {
    expect(
      chatSubscribeV184.clientFrameSchema.parse(keepingEdit),
    ).toMatchObject({ keptAnnotationIds: ["comment-1"] });
    for (const { contract } of Object.values(line.versions)) {
      if (contract.schemaVersion.minor >= V184.minor) continue;
      const read = contract.clientFrameSchema.safeParse(keepingEdit);
      if (read.success)
        expect(read.data).not.toHaveProperty("keptAnnotationIds");
    }
    expect(chatSubscribeV183.clientFrameSchema.parse(keepingEdit)).toEqual(
      chatSubscribeV183.clientFrameSchema.parse(plainEdit),
    );
  });

  it("sends the ids unchanged to a host that reads them", () => {
    const frame = chatSubscribeClientFrameSchema.parse(keepingEdit);

    expect(projectChatClientFrameForVersion(frame, V184)).toBe(frame);
  });

  it("refuses to drop a kept comment on the way to an older host", () => {
    const frame = chatSubscribeClientFrameSchema.parse(keepingEdit);

    expect(() => projectChatClientFrameForVersion(frame, V183)).toThrow(
      "keptAnnotationIds requires chat.subscribe@1.84",
    );
  });

  it("sends an edit that keeps nothing to an older host as it always was", () => {
    const frame = chatSubscribeClientFrameSchema.parse({
      ...plainEdit,
      keptAnnotationIds: [],
    });

    expect(projectChatClientFrameForVersion(frame, V183)).toEqual(
      chatSubscribeClientFrameSchema.parse(plainEdit),
    );
  });
});
