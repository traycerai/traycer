import { z } from "zod";
import {
  migrationIdSchema,
  sha256DigestSchema,
} from "@traycer/protocol/config/data-migration-contracts";
import type { CliError } from "../runner/errors";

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

export const handoffRecordSchema = z.object({
  request: handoffRequestSchema,
  profile: z.string(),
  dataRoot: z.string(),
  slot: z.string().nullable(),
  imageSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  callerPid: z.number().int().positive(),
  callerStartIdentity: z.string().regex(/^\d{1,20}$/u),
});

export type WindowsHandoffRecord = z.infer<typeof handoffRecordSchema>;

export type WindowsHostHandoffOutcome = {
  readonly exitCode: number;
  readonly errorMessage: string | null;
  readonly noRelaunch: boolean;
  readonly text: string | null;
};

export type WindowsHandoffOutcome =
  | WindowsHostHandoffOutcome
  | { readonly exitCode: number };

export const hostHandoffFailureReceiptSchema = z.object({
  command: hostStopCommandSchema,
  message: z.string(),
  kind: z.enum(["accepted", "finished", "no-relaunch"]).optional(),
});

export type HostHandoffFailure = z.infer<
  typeof hostHandoffFailureReceiptSchema
>;
export type HostHandoffStatus =
  | HostHandoffFailure
  | {
      readonly kind: "incomplete";
      readonly message: string;
    };

export function windowsHandoffErrorOutcome(
  error: CliError,
): WindowsHostHandoffOutcome {
  return {
    exitCode: error.exitCode,
    errorMessage: error.message,
    noRelaunch: false,
    text: null,
  };
}
