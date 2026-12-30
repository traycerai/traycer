import { z } from "zod";
import { canonicalJsonSha256 } from "../environment/canonical-sha256";
import { lazySchema } from "../framework/lazy-schema";

export { canonicalJsonStringify } from "../environment/canonical-sha256";

export const LIST_CHECK_REVISION = 1;
export const LIST_CHECK_HEADER = "x-traycer-list-check";
export const LIST_CHECK_UNSUPPORTED = "LIST_CHECK_UNSUPPORTED";
export const LIST_CHECK_ROUTES = {
  sandboxes: "/api/sandboxes/list-check",
  hosts: "/api/v3/hosts/list-check",
  chats: "/api/chats/list-check",
  status: "/api/chats/status-check",
} as const;

export type ListCheckOperation = keyof typeof LIST_CHECK_ROUTES;

// Provisional policy pending measurements. Different peer limits do not
// change the representation or invalidate an ordinary answer.
export const CHECK_BODY_BYTES = 32_768;
export const CHECK_ACCEPT_BYTES = 65_536;
export const PATCH_COMPARE_ROWS = 2_048;
export const BASE_TOTAL_BYTES = 16 * 1024 * 1024;
export const BASE_COUNT = 16;
export const PHONE_BASE_TOTAL_BYTES = 4 * 1024 * 1024;
export const PHONE_BASE_COUNT = 4;
export const HINT_COUNT = 32;
export const UNCHANGED_BODY_BYTES = 160;
export const CHAT_UNCHANGED_BODY_BYTES = 320;
export const PATCH_400_BYTES = 8_192;
export const WHOLE_OVERHEAD_BYTES = 192;

// Each 96-bit prefix takes exactly 16 unpadded base64url characters.
// For a full digest the last digit has two zero padding bits.
export const LIST_ROW_TAG_LENGTH = 16;
const digest = lazySchema(() =>
  z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
);
const revision = lazySchema(() => z.literal(LIST_CHECK_REVISION));
const digestCheck = lazySchema(() =>
  z.strictObject({ rev: revision, base: digest }),
);
const patchCheck = lazySchema(() =>
  digestCheck.extend({
    map: z
      .string()
      .regex(/^[A-Za-z0-9_-]*$/)
      .refine((value) => value.length % LIST_ROW_TAG_LENGTH === 0)
      .optional(),
  }),
);
const id = lazySchema(() => z.string().min(1));

// Inspect only the revision before applying the strict operation schema
// to the original body. A future revision may replace every other field.
export const listCheckFrameSchema = lazySchema(() =>
  z.object({ check: z.object({ rev: z.int().positive() }) }),
);

export const listCheckRequestSchemas = {
  sandboxes: lazySchema(() =>
    z.strictObject({ hostId: id.max(36).optional(), check: patchCheck }),
  ),
  hosts: lazySchema(() =>
    z.strictObject({
      include: z.union([z.string(), z.array(z.string())]).optional(),
      claimHostId: z.string().optional(),
      check: patchCheck,
    }),
  ),
  chats: lazySchema(() =>
    z.strictObject({
      taskId: id,
      includeTombstones: z.literal(true),
      changes: z.strictObject({ since: z.null() }),
      check: digestCheck,
    }),
  ),
  status: lazySchema(() =>
    z.strictObject({
      taskId: id,
      ids: z.array(id.max(36)).min(1).max(200),
      check: digestCheck,
    }),
  ),
} satisfies Record<ListCheckOperation, z.ZodType>;

export type ListCheckRequest<Op extends ListCheckOperation> = z.infer<
  (typeof listCheckRequestSchemas)[Op]
>;

// Inspect identity without copying or normalizing unknown fields. The
// ordinary operation's decoder still validates the assembled answer.
function wireRow<Key extends string>(...keys: Key[]) {
  return z.custom<Record<Key, string> & Record<string, unknown>>(
    (row) =>
      typeof row === "object" &&
      row !== null &&
      !Array.isArray(row) &&
      keys.every((key) => {
        if (!Object.hasOwn(row, key)) return false;
        const value: unknown = Reflect.get(row, key);
        return typeof value === "string" && value.length > 0;
      }),
  );
}

const result = { rev: revision, base: digest, digest };
const unchanged = lazySchema(() =>
  z.strictObject({ ...result, kind: z.literal("unchanged") }),
);

function patchAnswer<Data extends z.ZodType, Row extends z.ZodType>(
  data: Data,
  row: Row,
) {
  return z.discriminatedUnion("kind", [
    unchanged,
    z.strictObject({ ...result, kind: z.literal("whole"), data }),
    z.strictObject({
      ...result,
      kind: z.literal("patch"),
      order: z.array(z.union([z.int().nonnegative(), row])),
    }),
  ]);
}

export const listCheckAnswerSchemas = {
  sandboxes: lazySchema(() => {
    const row = wireRow("id");
    return patchAnswer(z.looseObject({ sandboxes: z.array(row) }), row);
  }),
  hosts: lazySchema(() => {
    const row = wireRow("hostId");
    return patchAnswer(z.looseObject({ hosts: z.array(row) }), row);
  }),
  chats: lazySchema(() => {
    const changeCursor = id.max(128);
    return z.discriminatedUnion("kind", [
      unchanged.extend({ changeCursor }),
      z.strictObject({
        ...result,
        kind: z.literal("whole"),
        changeCursor,
        data: z.looseObject({
          chats: z.array(wireRow("chatId")),
          tombstones: z.array(wireRow("chatId", "ownerUserId")),
          nextCursor: z.never().optional(),
          changeCursor: z.never().optional(),
          delta: z.never().optional(),
          sharingDefault: z.never().optional(),
        }),
      }),
    ]);
  }),
  status: lazySchema(() =>
    z.discriminatedUnion("kind", [
      unchanged,
      z.strictObject({
        ...result,
        kind: z.literal("whole"),
        data: z.looseObject({
          entries: z.array(wireRow("id")).min(1).max(200),
        }),
      }),
    ]),
  ),
} satisfies Record<ListCheckOperation, z.ZodType>;

export type ListCheckAnswer<Op extends ListCheckOperation> = z.infer<
  (typeof listCheckAnswerSchemas)[Op]
>;

function fingerprint(
  operation: ListCheckOperation,
  query: object,
  purpose: "row" | "answer",
  value: unknown,
): string {
  const hex = canonicalJsonSha256([
    "traycer-list",
    LIST_CHECK_REVISION,
    operation,
    purpose,
    query,
    value,
  ]);
  const digestHex = purpose === "answer" ? hex : hex.slice(0, 24);
  const bytes = digestHex.replace(/../g, (pair) =>
    String.fromCharCode(Number.parseInt(pair, 16)),
  );
  return btoa(bytes)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function listRowTag(
  operation: "sandboxes" | "hosts",
  query: object,
  row: object,
): string {
  return fingerprint(operation, query, "row", row);
}

/** Pass the complete ordered wire data, with a chat's fresh cursor kept outside. */
export function listAnswerDigest(
  operation: ListCheckOperation,
  query: object,
  data: object,
): string {
  return fingerprint(operation, query, "answer", data);
}
