import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The bot id shape that stored payloads and the profile-move bot owner still
 * carry, and the kind a host states for a task's chat. Every schema is a
 * `lazySchema` thunk (the lazy-import gate).
 */

/**
 * `bot_` + a 26-character Crockford ULID, the one shape the cloud mints
 * (`mintBotId`). Exact rather than "1-36 characters" so a host never carries a
 * client-supplied string that is not a bot id into a cloud call or a log line.
 * The first character is `[0-7]`: a ULID's 48-bit timestamp leaves the top
 * bits of its first base32 digit zero. Mirrored by the server's `isBotIdShape`.
 */
export const botIdSchema = lazySchema(() =>
  z.string().regex(/^bot_[0-7][0-9A-HJKMNP-TV-Z]{25}$/),
);

/**
 * What a chat of a task is, as the host that created it stated it once:
 *
 * - `bot`: a person's chat (a person's copy of another chat and a chat on an
 *   artifact included), or one an agent of another task started.
 * - `agent`: a child an agent of the same task started.
 * - `thread`: a thread of a bot; `threadOf` names which.
 *
 * Absent means the chat's own host has not stated it yet.
 */
export const chatKindSchema = lazySchema(() =>
  z.enum(["bot", "agent", "thread"]),
);
export type ChatKind = z.infer<typeof chatKindSchema>;
