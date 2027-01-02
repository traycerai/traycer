import { z } from "zod";
import { accountContextSchema } from "../common/schemas";
import { lazySchema } from "../framework/lazy-schema";
import {
  MAX_SANDBOX_PERIOD_MINUTES,
  sandboxCreateAcceptedSchema,
  sandboxOsSchema,
  type SandboxCreateAccepted,
  type SandboxCreateRequest,
} from "../host/sandbox-control";
import {
  environmentKeySchema,
  referenceSchema,
  targetedOperationSchema,
  type TargetedOperation,
} from "./multi-environment";
import type { OperationOutcome } from "./environment-operations";
import { operationOutcomeSchema } from "./operation-codecs";

export type ScopedSandboxCreateRequest = {
  request: SandboxCreateRequest;
  operation: TargetedOperation;
  payerId: string;
  confirmationRef: string;
};
export type ScopedSandboxCreateResult =
  | SandboxCreateAccepted
  | OperationOutcome;

// Mirror the form fields of the sandbox control plane. A null legacy
// environmentId leaves the explicit operation target as the only destination.
const formSchema = lazySchema(() =>
  z.strictObject({
    os: sandboxOsSchema,
    cpus: z.number().positive().max(1024),
    memoryMb: z.int().positive(),
    diskMb: z.int().positive().nullable(),
    region: z.string().min(1).max(32).nullable(),
    displayName: z.string().trim().min(1).max(191),
    idleMinutes: z.int().min(2).max(MAX_SANDBOX_PERIOD_MINUTES).nullable(),
    burst: z.boolean(),
    createdByHostId: z.string().uuid().nullable(),
    createdByAgentId: z.string().min(1).max(64).nullable(),
    environmentId: environmentKeySchema.nullable(),
    destroyAfterRestingMinutes: z
      .int()
      .nonnegative()
      .max(MAX_SANDBOX_PERIOD_MINUTES)
      .nullable(),
    createdByTaskId: z.string().min(1).max(64).nullable(),
    clientRequestId: z.string().min(1).max(64).nullable(),
    accountContext: accountContextSchema.optional(),
  }),
) satisfies z.ZodType<SandboxCreateRequest>;

export const scopedSandboxCreateRequestSchema = lazySchema(() =>
  z
    .strictObject({
      request: formSchema,
      operation: targetedOperationSchema,
      payerId: referenceSchema,
      confirmationRef: referenceSchema,
    })
    .refine(
      ({ request, operation }) =>
        request.environmentId === null ||
        request.environmentId === operation.target.environmentId,
    ),
) satisfies z.ZodType<ScopedSandboxCreateRequest>;

export const scopedSandboxCreateResultSchema = lazySchema(() =>
  z.union([operationOutcomeSchema, sandboxCreateAcceptedSchema]),
) satisfies z.ZodType<ScopedSandboxCreateResult>;
