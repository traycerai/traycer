// Answers a person acts on (an Undo another change superseded) are outcomes, not
// errors.
import { z } from "zod";
import {
  environmentItemKindSchema,
  type EnvironmentChangedBy,
  type EnvironmentNotice,
  type EnvironmentWriteOutcome,
} from "@traycer/protocol/host/environment-schemas";
import {
  ITEM_OS_VALUES,
  authnNoticesResponseSchema,
  authnUndoConflictSchema,
  authnUndoResponseSchema,
  type AuthnNoticeRow,
} from "./authn-environment-schemas";
import { configurationItemOs } from "./configuration-item-os";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  EnvironmentCloudError,
  NEEDS_PERMISSION_MESSAGE,
  environmentPath,
  errorBodyCode,
  isRedirect,
  isSuccess,
  sendSettings,
  type EnvironmentAnswer,
  type EnvironmentCloud,
  type EnvironmentHttpMethod,
} from "./environment-cloud";

const OFFLINE_MESSAGE = "This needs a connection to your environment.";
const REFUSED_MESSAGE = "Your environment did not accept this change.";
const NOTICE_GONE_MESSAGE = "This notice is no longer available.";

async function sendReview(
  cloud: EnvironmentCloud,
  method: EnvironmentHttpMethod,
  path: string,
  body: unknown,
): Promise<EnvironmentAnswer> {
  try {
    return await sendSettings(cloud, method, path, body);
  } catch (error) {
    if (error instanceof EnvironmentCloudError && error.kind === "no_response")
      throw new EnvironmentCloudError("no_response", OFFLINE_MESSAGE);
    throw error;
  }
}

function reviewRefusal(answer: EnvironmentAnswer): EnvironmentCloudError {
  return isRedirect(answer)
    ? new EnvironmentCloudError("unavailable", CLOUD_UNAVAILABLE_MESSAGE)
    : new EnvironmentCloudError("refused", REFUSED_MESSAGE);
}

function parseReview<T>(answer: EnvironmentAnswer, schema: z.ZodType<T>): T {
  if (!isSuccess(answer)) throw reviewRefusal(answer);
  const parsed = schema.safeParse(answer.body);
  if (!parsed.success)
    throw new EnvironmentCloudError("refused", REFUSED_MESSAGE);
  return parsed.data;
}

const noticeAddressSchema = z.tuple([
  z.number().int().nonnegative(),
  z.string().min(1),
  z.string().min(1),
  z.enum(ITEM_OS_VALUES).nullable(),
]);

/** Opaque to the screen; made and read here only. */
function noticeIdOf(row: AuthnNoticeRow): string {
  return JSON.stringify([row.revision, row.kind, row.key, row.os]);
}

function changedByOf(
  hostId: string | null,
  hostName: string | null,
): EnvironmentChangedBy {
  return hostId === null
    ? { kind: "dashboard" }
    : { kind: "host", hostId, hostLabel: hostName };
}

/**
 * `undoAvailable` says only that nothing superseded the change, not that this
 * reader may undo it: listing needs `read`, Undo `write`.
 */
export async function readNotices(
  cloud: EnvironmentCloud,
  environmentId: string,
): Promise<EnvironmentNotice[]> {
  const { notices: rows } = parseReview(
    await sendReview(
      cloud,
      "GET",
      `${environmentPath(environmentId)}/notices`,
      null,
    ),
    authnNoticesResponseSchema,
  );
  const notices: EnvironmentNotice[] = [];
  for (const row of rows) {
    const kind = environmentItemKindSchema.safeParse(row.kind);
    if (!kind.success) continue;
    notices.push({
      noticeId: noticeIdOf(row),
      kind: kind.data,
      key: row.key,
      os: configurationItemOs(row.os),
      source: row.source,
      from: changedByOf(row.hostId, row.hostName),
      writtenAt: row.writtenAt,
      undoAvailable: true,
    });
  }
  return notices;
}

/** authn applies an Undo at once, so it is never `pending`. */
export type UndoOutcome = Exclude<
  EnvironmentWriteOutcome,
  { readonly outcome: "pending" }
>;

/**
 * authn asks a grant of the host alone, so a 403 `executable_write_needs_grant` is
 * `needs_grant`; any other 403 is the person's role.
 */
export async function undoNotice(
  cloud: EnvironmentCloud,
  environmentId: string,
  noticeId: string,
): Promise<UndoOutcome> {
  let address: z.infer<typeof noticeAddressSchema> | null = null;
  try {
    const parsed = noticeAddressSchema.safeParse(JSON.parse(noticeId));
    if (parsed.success) address = parsed.data;
  } catch {
    address = null;
  }
  if (address === null) {
    throw new EnvironmentCloudError("refused", NOTICE_GONE_MESSAGE);
  }
  const [revision, kind, key, os] = address;
  const answer = await sendReview(
    cloud,
    "POST",
    `${environmentPath(environmentId)}/changes/${encodeURIComponent(String(revision))}/undo`,
    { kind, key, os },
  );
  if (answer.status === 403) {
    if (errorBodyCode(answer.body) === "executable_write_needs_grant")
      return { outcome: "needs_grant" };
    throw new EnvironmentCloudError("forbidden", NEEDS_PERMISSION_MESSAGE);
  }
  if (answer.status === 409) {
    const refused = authnUndoConflictSchema.safeParse(answer.body);
    if (refused.success && refused.data.code === "superseded") {
      const current = refused.data.current;
      return {
        outcome: "stale",
        currentRevision: current?.revision ?? null,
        changedBy: changedByOf(
          current?.writtenBy.hostId ?? null,
          current?.writtenBy.hostName ?? null,
        ),
      };
    }
    if (refused.success) {
      throw new EnvironmentCloudError("refused", NOTICE_GONE_MESSAGE);
    }
  }
  const undone = parseReview(answer, authnUndoResponseSchema);
  return { outcome: "saved", revision: undone.item.revision };
}
