import { z } from "zod";
import {
  migrationIdSchema,
  sha256DigestSchema,
} from "@traycer/protocol/config/data-migration-contracts";
import { CLI_ERROR_CODES, type CliError } from "../runner/errors";

export const handoffIdSchema = z.uuid();

const hostStopCommandSchema = z.enum([
  "host restart",
  "host update",
  "host stop",
  "host uninstall",
  "host service uninstall",
  "host free-port-and-restart",
  "host install",
  "host ensure",
  "host apply",
]);

export function windowsHostStopCommand(
  command: string,
): z.infer<typeof hostStopCommandSchema> | null {
  const parsed = hostStopCommandSchema.safeParse(command);
  return parsed.success ? parsed.data : null;
}

export const handoffRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("host"),
    command: hostStopCommandSchema,
    args: z.array(z.string()),
    cwd: z.string(),
  }),
  z.strictObject({
    kind: z.literal("move"),
    id: migrationIdSchema,
    revision: z.number().int().positive(),
    acceptedDigest: sha256DigestSchema.nullable(),
    plannedDigest: sha256DigestSchema.nullable(),
  }),
]);

export type WindowsHandoffRequest = z.infer<typeof handoffRequestSchema>;

export const handoffRecordSchema = z.strictObject({
  request: handoffRequestSchema,
  profile: z.string(),
  dataRoot: z.string(),
  slot: z.string().nullable(),
  imageSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  callerPid: z.number().int().positive(),
  callerStartIdentity: z.string().regex(/^\d{1,20}$/u),
  mode: z.enum(["exit", "wait"]),
});

export type WindowsHandoffRecord = z.infer<typeof handoffRecordSchema>;

/** The foreground a wait-mode worker answers, as its record names it. */
export type WindowsWaitingCaller = {
  readonly pid: number;
  readonly startIdentity: string;
};

export const handoffOutcomeSchema = z.strictObject({
  exitCode: z.number().int().nonnegative(),
  error: z
    .strictObject({
      code: z.enum(CLI_ERROR_CODES),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).nullable(),
    })
    .nullable(),
  data: z.unknown(),
  text: z.array(z.string()),
});

export type WindowsHandoffOutcome = z.infer<typeof handoffOutcomeSchema>;

export const handoffOutcomeReceiptSchema = handoffOutcomeSchema.extend({
  workerAncestry: z.enum(["outside-slot", "no-live-slot"]),
  workerInJob: z.boolean().nullable(),
});

const hostHandoffFailureSchema = z.strictObject({
  command: hostStopCommandSchema,
  message: z.string(),
  kind: z.literal("no-relaunch").optional(),
});

export type HostHandoffFailure = z.infer<typeof hostHandoffFailureSchema>;
export type HostHandoffStatus =
  | (HostHandoffFailure & { readonly incompleteReason?: string })
  | {
      readonly kind: "incomplete" | "interrupted-order-unknown";
      readonly message: string;
    };

export const hostHandoffFailureReceiptSchema = z.union([
  hostHandoffFailureSchema.extend({
    supersededDeadWorkerIds: z.array(handoffIdSchema).optional(),
  }),
  z.strictObject({
    kind: z.literal("cleared"),
    supersededDeadWorkerIds: z.array(handoffIdSchema),
  }),
]);

export type HostHandoffReceipt = z.infer<
  typeof hostHandoffFailureReceiptSchema
>;

export function windowsHandoffErrorOutcome(
  error: CliError,
): WindowsHandoffOutcome {
  return {
    exitCode: error.exitCode,
    error: { code: error.code, message: error.message, details: error.details },
    data: null,
    text: [],
  };
}
