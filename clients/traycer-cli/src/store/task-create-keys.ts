import { taskCreateSchema } from "@traycer/protocol/environment/operation-codecs";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { accountContextSchema } from "@traycer/protocol/common/schemas";
import { writeFileAtomic } from "@traycer/protocol/config/data-bootstrap-records";
import { CLI_ERROR_CODES, cliError, isErrnoException } from "../runner/errors";
import { withCliScopedFileLock } from "./cli-lock";

/**
 * The `traycer task create --idempotency-key` record: what makes a scheduled
 * create that runs twice, or is retried, start one Task.
 *
 * The host cannot be the dedupe. Each run mints its own ids and timestamps,
 * so two runs are two different requests to it, and its key cache is
 * per-process and lasts ten minutes. Local records outlive a host restart.
 * Completed results and ordinary task intents expire after 24 hours.
 * Unsettled environment-targeted intents keep their original operation.
 * Sandbox purchases and their unsettled task intents remain for recovery.
 * An unsettled sandbox task keeps the accepted host and purchase plan so
 * the caller can identify and reuse that sandbox after checking the Task.
 *
 * A run holds the key's file lock from the read to the last write, and
 * writes `intent` (the ids it is about to send) BEFORE the request goes out,
 * as a durable atomic write. `intent` with no `done` therefore means a create
 * may exist, and a later run with the key refuses rather than create a second
 * Task. After confirmation, an explicit key records `done` and an implicit
 * sandbox key is removed.
 */

/** The completed-task replay window and the age limit for automatic create replay without a sandbox ID. */
export const TASK_CREATE_KEY_TTL_MS = 24 * 60 * 60 * 1000;
export const TASK_CREATE_FINGERPRINT_VERSION = 2;

const LOCK_POLL_INTERVAL_MS = 50;

const taskSandboxPlanSchema = z.object({
  name: z.string().min(1),
  quote: z.string().min(1),
  environmentId: z.string().min(1).nullable(),
  teamId: z.string().min(1).nullable(),
  /** Who pays for a sandbox of the person's own. Absent, Personal does. */
  account: accountContextSchema.optional(),
  shape: z.object({
    os: z.enum(["linux", "windows"]),
    cpus: z.number().positive(),
    memoryMb: z.number().int().positive(),
    diskMb: z.number().int().positive().nullable(),
    region: z.string().min(1),
    idleMinutes: z.number().int().positive(),
    destroyAfterRestingMinutes: z.number().int().positive().nullable(),
  }),
});
export type TaskSandboxPlan = z.infer<typeof taskSandboxPlanSchema>;

const taskSandboxPurchaseSchema = z.object({
  hostId: z.string().min(1),
  plan: taskSandboxPlanSchema,
});
export type TaskSandboxPurchase = z.infer<typeof taskSandboxPurchaseSchema>;

const taskCreateKeyCommon = z.object({
  taskId: z.string().min(1),
  agentId: z.string().min(1),
  fingerprint: z.string().min(1),
  environmentReceipt: z
    .strictObject({
      create: taskCreateSchema,
      expiresAtMs: z.int().nonnegative(),
      opening: z.strictObject({
        messageId: z.uuid(),
        clientActionId: z.uuid(),
        createdAt: z.int().nonnegative(),
        digest: z.string().min(1),
      }),
      payerName: z.string().min(1),
      readerCount: z.int().nonnegative(),
    })
    .optional(),
  fingerprintVersion: z.literal(TASK_CREATE_FINGERPRINT_VERSION).optional(),
  writtenAt: z.number(),
});
const taskCreateKeyRecordSchema = z.discriminatedUnion("state", [
  taskCreateKeyCommon.extend({
    state: z.literal("sandbox"),
    plan: taskSandboxPlanSchema,
    hostId: z.string().min(1).nullable(),
  }),
  taskCreateKeyCommon.extend({
    state: z.literal("intent"),
    // Older intents only recorded that a sandbox had been purchased.
    sandboxPurchase: z
      .union([taskSandboxPurchaseSchema, z.literal(true)])
      .optional(),
  }),
  taskCreateKeyCommon.extend({
    state: z.literal("done"),
    sandboxName: z.string().min(1).optional(),
    defaultModel: z.string().min(1).optional(),
    destination: z
      .object({ selector: z.string().min(1), hostId: z.string().min(1) })
      .optional(),
  }),
]);
export type TaskCreateKeyRecord = z.infer<typeof taskCreateKeyRecordSchema>;

export type TaskCreateKeyRead =
  | { readonly kind: "absent" }
  | { readonly kind: "expired" }
  | { readonly kind: "damaged" }
  | {
      readonly kind: "sandbox";
      readonly record: Extract<TaskCreateKeyRecord, { state: "sandbox" }>;
    }
  | {
      readonly kind: "intent";
      readonly record: Extract<TaskCreateKeyRecord, { state: "intent" }>;
    }
  | {
      readonly kind: "done";
      readonly record: Extract<TaskCreateKeyRecord, { state: "done" }>;
    };

/**
 * One file per signed-in person and key. Named by a hash so the file name
 * carries neither the account id nor a key a script may have built from
 * something private.
 */
export function taskCreateKeyRecordPath(
  dir: string,
  userId: string,
  key: string,
): string {
  const name = createHash("sha256")
    .update(userId)
    .update("\0")
    .update(key)
    .digest("hex");
  return join(dir, `${name}.json`);
}

/**
 * Runs `fn` holding the key's lock. A run still waiting when `waitMs` ends
 * has done nothing, which is what its error says.
 */
export async function withTaskCreateKeyLock<T>(
  recordPath: string,
  waitMs: number,
  implicitKey: boolean | "environment",
  fn: () => Promise<T>,
): Promise<T> {
  await mkdir(dirname(recordPath), { recursive: true, mode: 0o700 });
  const outcome = await withCliScopedFileLock(
    {
      lockPath: `${recordPath}.lock`,
      reason: "task create",
      waitMs,
      pollIntervalMs: LOCK_POLL_INTERVAL_MS,
    },
    fn,
  );
  if (outcome.kind === "busy") {
    throw cliError({
      code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
      message:
        implicitKey === "environment"
          ? "traycer: the same command is still running. This run created nothing. Wait for the first command's result."
          : implicitKey
            ? "traycer: the same sandbox command is still running. This run created nothing. Wait for the first command's result."
            : "traycer: another run with this --idempotency-key is still creating its Task. This run created nothing; run it again to read that run's result.",
      details: null,
      exitCode: 75, // EX_TEMPFAIL - caller may retry
    });
  }
  return outcome.result;
}

export async function readTaskCreateKey(
  recordPath: string,
  now: number,
): Promise<TaskCreateKeyRead> {
  let raw: string;
  try {
    raw = await readFile(recordPath, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return { kind: "absent" };
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "damaged" };
  }
  const record = taskCreateKeyRecordSchema.safeParse(parsed);
  if (!record.success) return { kind: "damaged" };
  if (
    (record.data.state === "done" ||
      (record.data.state === "intent" &&
        record.data.sandboxPurchase === undefined &&
        record.data.environmentReceipt === undefined)) &&
    now - record.data.writtenAt > TASK_CREATE_KEY_TTL_MS
  ) {
    return { kind: "expired" };
  }
  switch (record.data.state) {
    case "sandbox":
      return { kind: "sandbox", record: record.data };
    case "intent":
      return { kind: "intent", record: record.data };
    case "done":
      return { kind: "done", record: record.data };
  }
}

/** Durable: on disk, with the rename flushed, when this resolves. */
export async function writeTaskCreateKey(
  recordPath: string,
  record: TaskCreateKeyRecord,
): Promise<void> {
  await mkdir(dirname(recordPath), { recursive: true, mode: 0o700 });
  await writeFileAtomic(recordPath, JSON.stringify(record));
}

export async function clearTaskCreateKey(recordPath: string): Promise<void> {
  await rm(recordPath, { force: true });
}
