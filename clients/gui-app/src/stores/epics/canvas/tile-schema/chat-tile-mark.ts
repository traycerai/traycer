/**
 * The mark a chat's tab last wore, saved on its tile beside its title. It is
 * read back only to draw the tab until the task's lists have answered.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";
import type { DesktopJsonValue } from "@/lib/windows/types";

const chatTileMarkSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("bot"),
      appearance: chatAppearanceSchema.nullable(),
    }),
    z.object({ kind: z.literal("thread") }),
    z.object({ kind: z.literal("agent") }),
  ]),
);
export type ChatTileMark = z.infer<typeof chatTileMarkSchema>;

interface ChatMarkField {
  readonly chatMark?: ChatTileMark | undefined;
}

/** A mark this build cannot read is no mark; the tile itself is kept. */
export function parseChatMarkField(value: unknown): ChatMarkField {
  if (value === undefined) return {};
  const parsed = chatTileMarkSchema.safeParse(value);
  return parsed.success ? { chatMark: parsed.data } : {};
}

export function serializeChatMarkField(
  field: ChatMarkField,
): Readonly<Record<string, DesktopJsonValue>> {
  const mark = field.chatMark;
  if (mark === undefined) return {};
  if (mark.kind !== "bot") return { chatMark: { kind: mark.kind } };
  const { appearance } = mark;
  return {
    chatMark: {
      kind: "bot",
      appearance:
        appearance === null
          ? null
          : {
              mark:
                appearance.mark === null
                  ? null
                  : {
                      kind: appearance.mark.kind,
                      shape: appearance.mark.shape,
                    },
              color: appearance.color,
              eyewear: appearance.eyewear ?? null,
              accessory: appearance.accessory ?? null,
              createdColor: appearance.createdColor ?? null,
            },
    },
  };
}
