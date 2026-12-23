import { describe, expect, it } from "vitest";
import {
  sandboxHandoffBindingSchema,
  sandboxHandoffPlanBodySchema,
} from "@traycer/protocol/host/sandbox-handoff";
import { sandboxSummarySchema } from "@traycer/protocol/host/sandbox-control";

const OPERATION_KEY = "01J00000000000000000000000";
const HOST_ID = "8f6f2d7e-1f43-4c1e-9d63-1e3a7d2c9b10";
const REQUEST_KEY = "2b1f6c0e-5a47-4d0e-8c1a-6f3b9d2e7a41";

/**
 * The smallest valid row. The summary fixture in
 * sandbox-summary-phase-and-routes.test.ts is module-private, so this
 * mirrors its fields; only `handoff` varies below.
 */
const SANDBOX_ROW = {
  id: "sbx_test_1",
  hostId: HOST_ID,
  kind: "agent",
  provider: "firecracker",
  region: "us-east",
  os: "linux",
  cpus: 2,
  memoryMb: 4096,
  diskMb: 20480,
  displayName: "build-box",
  state: "awake",
  frozen: false,
  failureCode: null,
  idleMinutes: null,
  burst: false,
  createdByHostId: null,
  createdByAgentId: null,
  createdAt: 1_791_000_000_000,
  lastTransitionAt: 1_791_000_010_000,
  lastActivityAt: null,
  destroyedAt: null,
  priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
};

const OFFER = {
  allocationId: "alloc_test_1",
  revision: 3,
  tenure: "active",
  retainedUntil: null,
  offer: "give",
  returnTo: null,
  pendingOperationKey: null,
};

const BINDING = {
  wireVersion: 1,
  operationKey: OPERATION_KEY,
  kind: "give",
  allocationId: "alloc_test_1",
  expectedRevision: 3,
  sourceSandboxId: "sbx_test_1",
  sourceHostId: HOST_ID,
  sourceRegistrationGeneration: 2,
  destinationEnvironmentId: "env_test_1",
  destination: { mode: "fresh" },
  storageDisposition: "retain-private",
  quote: {
    sourceRetainedMcPerHour: 2,
    destinationStartAwakeMcPerHour: 120,
    destinationCeilingAwakeMcPerHour: 480,
    retentionDays: 7,
  },
  disclosureVersion: 1,
  expiresAt: 1_791_000_000_000,
};

describe("sandboxSummarySchema handoff", () => {
  it("leaves handoff off a row that carries none", () => {
    expect(sandboxSummarySchema.parse(SANDBOX_ROW).handoff).toBeUndefined();
  });

  it("keeps a valid handoff exactly", () => {
    expect(
      sandboxSummarySchema.parse({ ...SANDBOX_ROW, handoff: OFFER }).handoff,
    ).toEqual(OFFER);
  });

  it("reads an unknown offer verb as null", () => {
    expect(
      sandboxSummarySchema.parse({
        ...SANDBOX_ROW,
        handoff: { ...OFFER, offer: "lend" },
      }).handoff,
    ).toEqual({ ...OFFER, offer: null });
  });

  it("drops an unreadable handoff and still parses the row", () => {
    const row = sandboxSummarySchema.parse({
      ...SANDBOX_ROW,
      handoff: { ...OFFER, tenure: "borrowed" },
    });
    expect(row.handoff).toBeUndefined();
    expect(row.id).toBe("sbx_test_1");
  });
});

describe("the OSS mirror of the handoff wire", () => {
  it("accepts a give onto a fresh destination and refuses one that reopens", () => {
    const give = {
      kind: "give",
      destinationEnvironmentId: "env_test_1",
      destination: { mode: "fresh" },
      retentionDays: 7,
      requestKey: REQUEST_KEY,
    };
    expect(sandboxHandoffPlanBodySchema.parse(give)).toEqual(give);
    expect(
      sandboxHandoffPlanBodySchema.safeParse({
        ...give,
        destination: { mode: "reopen-retained" },
      }).success,
    ).toBe(false);
  });

  it("accepts a return with no environment and refuses one that names it", () => {
    const ret = {
      kind: "return",
      destination: { mode: "reopen-retained" },
      retentionDays: 30,
      requestKey: REQUEST_KEY,
    };
    expect(sandboxHandoffPlanBodySchema.parse(ret)).toEqual(ret);
    expect(
      sandboxHandoffPlanBodySchema.safeParse({
        ...ret,
        destinationEnvironmentId: "env_test_1",
      }).success,
    ).toBe(false);
  });

  it("refuses retentionDays other than 7 or 30", () => {
    expect(
      sandboxHandoffPlanBodySchema.safeParse({
        kind: "return",
        destination: { mode: "reopen-retained" },
        retentionDays: 14,
        requestKey: REQUEST_KEY,
      }).success,
    ).toBe(false);
  });

  it("keeps a valid binding and refuses an extra key, wireVersion 2 or a lowercase operationKey", () => {
    expect(sandboxHandoffBindingSchema.parse(BINDING)).toEqual(BINDING);
    for (const bad of [
      { ...BINDING, sourceSharingGeneration: 4 },
      { ...BINDING, wireVersion: 2 },
      { ...BINDING, operationKey: "01j00000000000000000000000" },
    ]) {
      expect(sandboxHandoffBindingSchema.safeParse(bad).success).toBe(false);
    }
  });
});
