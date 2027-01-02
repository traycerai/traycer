import { describe, expect, it } from "vitest";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  SANDBOX_FROZEN_RETENTION_DAYS,
  SANDBOX_NOT_CREATABLE_REASON_PLAN_MEMORY,
  SANDBOX_REFUSAL_CODE_TEAM_PODS_FULL,
  SANDBOX_RESUME_SLOT_UNAVAILABLE,
  SANDBOX_RESUME_UNANSWERED,
  SANDBOX_START_SLOT_UNAVAILABLE,
  SANDBOX_START_UNANSWERED,
  sandboxAutomationResponseSchema,
  sandboxCatalogueSchema,
  sandboxCostSchema,
  sandboxCreateAcceptedSchema,
  sandboxFilesStillSavingMessage,
  sandboxListResponseSchema,
  sandboxNoRoomMessage,
  sandboxPatchRequestSchema,
  sandboxPodSchema,
  sandboxCancelWakeRequestSchema,
  sandboxCancelWakeResponseSchema,
  sandboxRefusalBodySchema,
  sandboxSummarySchema,
  sandboxWakeUnansweredMessage,
  type SandboxCancelWakeRequest,
  type SandboxCancelWakeResponse,
  sandboxSupportReference,
} from "@traycer/protocol/host/sandbox-control";
import {
  scopedSandboxCreateRequestSchema,
  scopedSandboxCreateResultSchema,
} from "../../environment/scoped-sandbox";
import { scopedBytes } from "../../environment/__tests__/environment-operations-fixtures";
import { taskCreateSchema } from "../../environment/operation-codecs";
import { SANDBOX_RATE_LIMIT_FIXTURE } from "./sandbox-rate-limit-fixture";

/**
 * Fixtures copied from traycer-server's `toSandboxView`, `buildCatalogue` and
 * the `/api/sandboxes` route bodies, so a drift between the mirror and the
 * server shows up here first.
 */
const OPERATION_ID = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";

const SANDBOX_VIEW = {
  id: "sbx_1",
  hostId: "8f6f2d7e-1f43-4c1e-9d63-1e3a7d2c9b10",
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

describe("sandbox control plane mirror", () => {
  it("keeps the optional program settings on new servers and reads legacy summaries", () => {
    const fields = {
      keepProgramsMinutes: 4320,
      programsUntil: 1770000000000,
      programState: "saved",
    };
    expect(
      sandboxSummarySchema.parse({ ...SANDBOX_VIEW, ...fields }),
    ).toMatchObject(fields);
    expect(sandboxSummarySchema.parse(SANDBOX_VIEW)).not.toHaveProperty(
      "keepProgramsMinutes",
    );
    expect(
      sandboxCatalogueSchema.parse({
        providers: [],
        keepProgramsMaxMinutes: 10080,
      }),
    ).toHaveProperty("keepProgramsMaxMinutes", 10080);
  });

  it.each([
    ["programState", "restoring"],
    ["keepProgramsMinutes", 719],
    ["programsUntil", "tomorrow"],
  ] as const)(
    "drops only an unreadable %s from the summary and list",
    (field, value) => {
      const fields = {
        programState: "saved",
        keepProgramsMinutes: 1440,
        programsUntil: 1770000000000,
      };
      const row = { ...SANDBOX_VIEW, ...fields, [field]: value };
      const expected = { id: row.id, ...fields, [field]: undefined };
      expect(sandboxSummarySchema.parse(row)).toMatchObject(expected);
      const list = sandboxListResponseSchema.parse({
        sandboxes: [row, { ...SANDBOX_VIEW, id: "sbx_2" }],
      });
      expect(list.sandboxes).toMatchObject([expected, { id: "sbx_2" }]);
    },
  );

  it("drops an unreadable program maximum but keeps the catalogue", () => {
    const catalogue = sandboxCatalogueSchema.parse({
      providers: [],
      offeredAgents: ["builder"],
      keepProgramsMaxMinutes: "unknown",
    });
    expect(catalogue.keepProgramsMaxMinutes).toBeUndefined();
    expect(catalogue.offeredAgents).toEqual(["builder"]);
  });

  it("still rejects a program period below 720 in a settings request", () => {
    const request = {
      displayName: null,
      idleMinutes: null,
      destroyAfterRestingMinutes: null,
      keepProgramsMinutes: 720,
    };
    expect(sandboxPatchRequestSchema.parse(request)).toEqual(request);
    expect(
      sandboxPatchRequestSchema.safeParse({
        ...request,
        keepProgramsMinutes: 719,
      }).success,
    ).toBe(false);
  });

  it("passes through a disk warning with or without member permission", () => {
    for (const warning of [
      { diskWritesUncertain: true },
      { diskWritesUncertain: true, diskWarningStopId: OPERATION_ID },
    ]) {
      expect(
        sandboxSummarySchema.parse({ ...SANDBOX_VIEW, ...warning }),
      ).toMatchObject(warning);
    }
  });
  it("parses a list of SandboxView rows, unpriced ones included", () => {
    const parsed = sandboxListResponseSchema.parse({
      sandboxes: [SANDBOX_VIEW, { ...SANDBOX_VIEW, priceMcPerHour: null }],
    });
    expect(parsed.sandboxes).toHaveLength(2);
    expect(parsed.sandboxes[1]?.priceMcPerHour).toBeNull();
  });

  it("tolerates a field the server adds, and refuses an unknown state", () => {
    expect(
      sandboxListResponseSchema.safeParse({
        sandboxes: [{ ...SANDBOX_VIEW, costSoFarMc: 10 }],
      }).success,
    ).toBe(true);
    expect(
      sandboxListResponseSchema.safeParse({
        sandboxes: [{ ...SANDBOX_VIEW, state: "hibernating" }],
      }).success,
    ).toBe(false);
  });

  describe("rateLimit", () => {
    it("is absent for a row with no quota wait, and carries the shared fixture's exact wire shape when the row has one", () => {
      const absent = sandboxListResponseSchema.parse({
        sandboxes: [SANDBOX_VIEW],
      });
      expect(absent.sandboxes[0]?.rateLimit).toBeUndefined();

      const limited = sandboxListResponseSchema.parse({
        sandboxes: [{ ...SANDBOX_VIEW, ...SANDBOX_RATE_LIMIT_FIXTURE }],
      });
      expect(limited.sandboxes[0]?.rateLimit).toEqual(
        SANDBOX_RATE_LIMIT_FIXTURE.rateLimit,
      );
    });

    it("refuses a rateLimit that is not the literal limited: true, or a non-finite retryAfterAt", () => {
      expect(
        sandboxListResponseSchema.safeParse({
          sandboxes: [
            {
              ...SANDBOX_VIEW,
              rateLimit: { limited: false, retryAfterAt: null },
            },
          ],
        }).success,
      ).toBe(false);
      expect(
        sandboxListResponseSchema.safeParse({
          sandboxes: [
            {
              ...SANDBOX_VIEW,
              rateLimit: {
                limited: true,
                retryAfterAt: Number.POSITIVE_INFINITY,
              },
            },
          ],
        }).success,
      ).toBe(false);
    });
  });

  it("preserves a row's wake budget and accepts older rows without it", () => {
    expect(
      sandboxListResponseSchema.parse({
        sandboxes: [{ ...SANDBOX_VIEW, wakeBudgetMs: 300_000 }],
      }).sandboxes[0]?.wakeBudgetMs,
    ).toBe(300_000);
    expect(
      sandboxListResponseSchema.safeParse({ sandboxes: [SANDBOX_VIEW] })
        .success,
    ).toBe(true);
  });

  it("preserves offered agents with the catalogue's shape bounds and from-prices", () => {
    const parsed = sandboxCatalogueSchema.parse({
      offeredAgents: ["traycer"],
      providers: [
        {
          provider: "firecracker",
          os: ["linux"],
          shape: {
            cpuMin: 1,
            cpuMax: 16,
            cpuStep: 1,
            memoryPerCpuMinMb: 1024,
            memoryPerCpuMaxMb: 8192,
            memoryMinMb: 1024,
            memoryMaxMb: 65536,
            memoryStepMb: 512,
            diskMinMb: 10240,
            diskMaxMb: 102400,
            diskDefaultMb: 20480,
          },
          suspendFidelity: "memory",
          stoppedStorage: "snapshot",
          wakeClass: "resume",
          dockerInGuest: true,
          creatable: true,
          notCreatableReason: null,
          regions: [
            {
              id: "us-east",
              label: "US East",
              fromPriceMcPerHour: { awakeMc: 60, suspendedMc: 2, stoppedMc: 1 },
            },
          ],
        },
      ],
    });
    expect(parsed.providers[0]?.shape.diskDefaultMb).toBe(20480);
    expect(parsed.providers[0]?.regions[0]?.fromPriceMcPerHour).toEqual({
      awakeMc: 60,
      suspendedMc: 2,
      stoppedMc: 1,
    });
    expect(parsed.offeredAgents).toEqual(["traycer"]);
  });

  describe("shapes", () => {
    const BOUNDS = {
      cpuMin: 1,
      cpuMax: 16,
      cpuStep: 1,
      memoryPerCpuMinMb: 1024,
      memoryPerCpuMaxMb: 8192,
      memoryMinMb: 1024,
      memoryMaxMb: 65536,
      memoryStepMb: 512,
      diskMinMb: 10240,
      diskMaxMb: 102400,
      diskDefaultMb: 20480,
    };
    const ROW = {
      provider: "firecracker",
      os: ["linux"],
      shape: BOUNDS,
      suspendFidelity: "memory",
      stoppedStorage: "snapshot",
      wakeClass: "resume",
      dockerInGuest: true,
      regions: [
        {
          id: "us",
          label: "US",
          fromPriceMcPerHour: { awakeMc: 60, suspendedMc: 2, stoppedMc: 1 },
        },
      ],
    };
    const SMALL = { cpus: 1, memoryMb: 1024, diskMb: 10240, default: false };
    const DEFAULT = { cpus: 2, memoryMb: 4096, diskMb: 20480, default: true };

    function shapesOf(shapes: unknown): unknown {
      return sandboxCatalogueSchema.parse({
        providers: [{ ...ROW, shapes }],
      }).providers[0]?.shapes;
    }

    it("parses a provider's listed shapes", () => {
      expect(shapesOf([SMALL, DEFAULT])).toEqual([SMALL, DEFAULT]);
    });

    // Prevents a client failing on a catalogue from a server that predates the list.
    it("reads a server that lists no shapes as none", () => {
      expect(
        sandboxCatalogueSchema.parse({ providers: [ROW] }).providers[0]?.shapes,
      ).toBeNull();
    });

    // Prevents one bad entry failing the whole catalogue.
    it("reads a list with a bad entry as none and still parses the catalogue", () => {
      expect(shapesOf([SMALL, { ...DEFAULT, cpus: "two" }])).toBeNull();
    });

    // Prevents a client staging a size no rung is the default of.
    it("reads a list without exactly one default as none", () => {
      expect(shapesOf([SMALL, { ...DEFAULT, default: false }])).toBeNull();
      expect(shapesOf([{ ...SMALL, default: true }, DEFAULT])).toBeNull();
    });
  });

  describe("creatable and notCreatableReason", () => {
    // An older server's provider row: neither field.
    const OLDER_ROW = {
      provider: "firecracker",
      os: ["linux"],
      shape: {
        cpuMin: 1,
        cpuMax: 16,
        cpuStep: 1,
        memoryPerCpuMinMb: 1024,
        memoryPerCpuMaxMb: 8192,
        memoryMinMb: 1024,
        memoryMaxMb: 65536,
        memoryStepMb: 512,
        diskMinMb: 10240,
        diskMaxMb: 102400,
        diskDefaultMb: 10240,
      },
      suspendFidelity: "memory",
      stoppedStorage: "snapshot",
      wakeClass: "resume",
      dockerInGuest: true,
      regions: [
        {
          id: "us",
          label: "US",
          fromPriceMcPerHour: { awakeMc: 60, suspendedMc: 2, stoppedMc: 1 },
        },
      ],
    };

    // Prevents a client failing on a region from a server before per-unit rates.
    it("reads an older server's region with no per-unit pricing", () => {
      const row = sandboxCatalogueSchema.parse({ providers: [OLDER_ROW] })
        .providers[0];
      expect(row?.regions[0]?.pricing).toBeNull();
    });

    // Prevents a client failing on, or hiding, a catalogue from a server that predates the fields.
    it("reads an older server's row as creatable with no reason", () => {
      const row = sandboxCatalogueSchema.parse({ providers: [OLDER_ROW] })
        .providers[0];
      expect(row?.creatable).toBe(true);
      expect(row?.notCreatableReason).toBeNull();
    });

    it.each([
      {},
      {
        suspendedMemoryGbHourMillicredits: null,
        awakeDiskGbHourMillicredits: null,
      },
      { suspendedMemoryGbHourMillicredits: 30, awakeDiskGbHourMillicredits: 2 },
      { suspendedMemoryGbHourMillicredits: 0, awakeDiskGbHourMillicredits: 0 },
    ])(
      "preserves optional pricing rates and accepts older pricing payloads",
      (optional) => {
        const pricing = {
          vcpuHourMillicredits: 50,
          memoryGbHourMillicredits: 25,
          diskGbHourMillicredits: 0.5,
          multiplier: 1.25,
          ...optional,
        };
        const row = sandboxCatalogueSchema.parse({
          providers: [
            {
              ...OLDER_ROW,
              regions: [{ ...OLDER_ROW.regions[0], pricing }],
            },
          ],
        }).providers[0];
        expect(row?.regions[0]?.pricing).toEqual(pricing);
      },
    );

    const TEMPLATE_FORM = {
      kind: "template",
      object: "gs://templates/platform-v1/manifest.json",
      digest: "a".repeat(64),
    };
    const readinessOf = (
      identity: { generationId: string | null; launchForm: unknown },
      result: unknown,
    ) => ({
      request: {
        os: "linux",
        shape: { cpus: 2, memoryMb: 4096, diskMb: 20480 },
        region: "us",
        ...identity,
      },
      result,
    });
    const parseReadiness = (readiness: unknown) =>
      sandboxCatalogueSchema.safeParse({
        providers: [{ ...OLDER_ROW, createBudgetMs: 480_000, readiness }],
      });

    it.each([
      readinessOf({ generationId: "gen-one", launchForm: null }, { warm: 0 }),
      readinessOf({ generationId: "gen-one", launchForm: null }, { warm: 2 }),
      readinessOf(
        { generationId: null, launchForm: TEMPLATE_FORM },
        { warm: 3 },
      ),
      readinessOf(
        { generationId: null, launchForm: TEMPLATE_FORM },
        { warm: 0 },
      ),
      readinessOf(
        { generationId: "gen-one", launchForm: null },
        { warm: null },
      ),
      readinessOf({ generationId: null, launchForm: null }, { warm: null }),
    ])(
      "preserves the echoed readiness identity and warm count, and the derived create budget",
      (readiness) => {
        const parsed = parseReadiness(readiness);
        expect(parsed.success).toBe(true);
        const row = parsed.success ? parsed.data.providers[0] : undefined;
        expect(row?.readiness).toEqual(readiness);
        expect(row?.createBudgetMs).toBe(480_000);
      },
    );

    it.each([
      [
        "a generation and a launch form together",
        readinessOf(
          { generationId: "gen-one", launchForm: TEMPLATE_FORM },
          { warm: null },
        ),
      ],
      [
        "a count with neither a generation nor a launch form",
        readinessOf({ generationId: null, launchForm: null }, { warm: 1 }),
      ],
      [
        "the retired cold arm",
        readinessOf(
          { generationId: "gen-one", launchForm: null },
          { cold: 120_001 },
        ),
      ],
      [
        "a launch form whose digest is not a sha256",
        readinessOf(
          {
            generationId: null,
            launchForm: { ...TEMPLATE_FORM, digest: "not-a-digest" },
          },
          { warm: 1 },
        ),
      ],
      [
        "a fractional count",
        readinessOf(
          { generationId: "gen-one", launchForm: null },
          { warm: 1.5 },
        ),
      ],
    ])(
      "drops %s to an undefined readiness while the provider and its create budget survive",
      (_name, readiness) => {
        const parsed = parseReadiness(readiness);
        expect(parsed.success).toBe(true);
        const row = parsed.success ? parsed.data.providers[0] : undefined;
        expect(row?.readiness).toBeUndefined();
        expect(row?.createBudgetMs).toBe(480_000);
        expect(row?.provider).toBe(OLDER_ROW.provider);
      },
    );

    it.each([73_000, 0, null])(
      "preserves the catalogue entry's measured create duration %s and accepts older entries without it",
      (measured) => {
        const parsed = sandboxCatalogueSchema.parse({
          providers: [
            { ...OLDER_ROW, coldCreateMeasuredMs: measured },
            OLDER_ROW,
          ],
        });
        expect(parsed.providers[0]?.coldCreateMeasuredMs).toBe(measured);
        expect(parsed.providers[1]?.coldCreateMeasuredMs).toBeUndefined();
      },
    );

    it("preserves a region's exact per-shape prices, zero rates included, and accepts older regions without them", () => {
      const shapePrices = [
        {
          cpus: 2,
          memoryMb: 4096,
          diskMb: 20480,
          priceMcPerHour: { awakeMc: 333, suspendedMc: 0, stoppedMc: 0 },
        },
      ];
      const parsed = sandboxCatalogueSchema.parse({
        providers: [
          {
            ...OLDER_ROW,
            regions: [
              { ...OLDER_ROW.regions[0], shapePrices },
              OLDER_ROW.regions[0],
            ],
          },
        ],
      }).providers[0];
      expect(parsed?.regions[0]?.shapePrices).toEqual(shapePrices);
      expect(parsed?.regions[1]?.shapePrices).toBeUndefined();
    });

    describe("an invalid optional enrichment never fails the catalogue", () => {
      const PRICING = {
        vcpuHourMillicredits: 50,
        memoryGbHourMillicredits: 25,
        diskGbHourMillicredits: 0.5,
        suspendedMemoryGbHourMillicredits: 30,
        awakeDiskGbHourMillicredits: 2,
        multiplier: 1.25,
      };
      const PRICED_REGION = { ...OLDER_ROW.regions[0], pricing: PRICING };
      const parseProvider = (overrides: object) => {
        const parsed = sandboxCatalogueSchema.safeParse({
          providers: [{ ...OLDER_ROW, ...overrides }],
        });
        expect(parsed.success).toBe(true);
        return parsed.success ? parsed.data.providers[0] : undefined;
      };

      it.each([-1, 0, "480000"])(
        "reads create budget %j as absent",
        (createBudgetMs) => {
          expect(parseProvider({ createBudgetMs })?.createBudgetMs).toBe(
            undefined,
          );
        },
      );

      it.each([-5, "73000"])(
        "reads measured create duration %j as absent",
        (coldCreateMeasuredMs) => {
          expect(
            parseProvider({ coldCreateMeasuredMs })?.coldCreateMeasuredMs,
          ).toBe(undefined);
        },
      );

      it("reads a malformed disk step as absent and keeps the bounds", () => {
        const shape = parseProvider({
          shape: { ...OLDER_ROW.shape, diskStepMb: 0 },
        })?.shape;
        expect(shape).toEqual(OLDER_ROW.shape);
      });

      it.each([
        ["suspendedMemoryGbHourMillicredits", "awakeDiskGbHourMillicredits"],
        ["awakeDiskGbHourMillicredits", "suspendedMemoryGbHourMillicredits"],
      ] as const)(
        "reads a malformed %s as absent and keeps %s and the required rates",
        (broken, kept) => {
          const pricing = parseProvider({
            regions: [
              { ...PRICED_REGION, pricing: { ...PRICING, [broken]: -1 } },
            ],
          })?.regions[0]?.pricing;
          const { [broken]: _dropped, ...expected } = PRICING;
          expect(pricing).toEqual(expected);
          expect(pricing?.[kept]).toBe(PRICING[kept]);
        },
      );

      it("reads malformed required unit rates as no region pricing", () => {
        const region = parseProvider({
          regions: [
            {
              ...PRICED_REGION,
              pricing: { ...PRICING, vcpuHourMillicredits: -1 },
            },
          ],
        })?.regions[0];
        expect(region?.pricing).toBeNull();
        expect(region?.fromPriceMcPerHour).toEqual(
          OLDER_ROW.regions[0].fromPriceMcPerHour,
        );
      });

      it("reads malformed exact shape prices as absent and keeps the region", () => {
        const region = parseProvider({
          regions: [
            {
              ...OLDER_ROW.regions[0],
              shapePrices: [
                {
                  cpus: 0,
                  memoryMb: 4096,
                  diskMb: 20480,
                  priceMcPerHour: { awakeMc: 1, suspendedMc: 1, stoppedMc: 1 },
                },
              ],
            },
          ],
        })?.regions[0];
        expect(region?.shapePrices).toBeUndefined();
        expect(region?.id).toBe(OLDER_ROW.regions[0].id);
      });

      it("reads malformed offered agents as absent and keeps the providers", () => {
        const parsed = sandboxCatalogueSchema.safeParse({
          providers: [OLDER_ROW],
          offeredAgents: [1, 2],
        });
        expect(parsed.success).toBe(true);
        expect(parsed.success ? parsed.data.offeredAgents : []).toBeUndefined();
        expect(parsed.success ? parsed.data.providers : []).toHaveLength(1);
      });

      it("reads a malformed not-creatable reason as null", () => {
        expect(
          parseProvider({ notCreatableReason: 7 })?.notCreatableReason,
        ).toBeNull();
      });

      it.each([
        ["suspend fidelity", { suspendFidelity: 5 }],
        ["bounds", { shape: { ...OLDER_ROW.shape, cpuMin: -1 } }],
        ["os list", { os: "linux" }],
        ["region id", { regions: [{ ...OLDER_ROW.regions[0], id: "" }] }],
      ])(
        "still fails the catalogue for malformed core %s",
        (_name, overrides) => {
          expect(
            sandboxCatalogueSchema.safeParse({
              providers: [{ ...OLDER_ROW, ...overrides }],
            }).success,
          ).toBe(false);
        },
      );
    });

    it("preserves the disk rounding step while accepting older bounds without it", () => {
      expect(
        sandboxCatalogueSchema.parse({
          providers: [
            { ...OLDER_ROW, shape: { ...OLDER_ROW.shape, diskStepMb: 1024 } },
          ],
        }).providers[0]?.shape.diskStepMb,
      ).toBe(1024);
      expect(
        sandboxCatalogueSchema.parse({ providers: [OLDER_ROW] }).providers[0]
          ?.shape.diskStepMb,
      ).toBeUndefined();
    });

    // Prevents a client dropping the reason a provider offers no shape.
    it("keeps creatable false and its reason", () => {
      const row = sandboxCatalogueSchema.parse({
        providers: [
          {
            ...OLDER_ROW,
            creatable: false,
            notCreatableReason: SANDBOX_NOT_CREATABLE_REASON_PLAN_MEMORY,
          },
        ],
      }).providers[0];
      expect(row?.creatable).toBe(false);
      expect(row?.notCreatableReason).toBe("plan-memory-below-host-minimum");
    });
  });

  it("keeps a standalone sandbox bound to the confirmed target and payer", () => {
    const { operation } = taskCreateSchema.parse(
      JSON.parse(scopedBytes.create),
    );
    const {
      os,
      cpus,
      memoryMb,
      diskMb,
      region,
      displayName,
      idleMinutes,
      burst,
      createdByHostId,
      createdByAgentId,
    } = SANDBOX_VIEW;
    const request = {
      os,
      cpus,
      memoryMb,
      diskMb,
      region,
      displayName,
      idleMinutes,
      burst,
      createdByHostId,
      createdByAgentId,
      environmentId: null,
      destroyAfterRestingMinutes: 0,
      createdByTaskId: null,
      clientRequestId: "create",
    };
    const create = {
      request,
      operation,
      payerId: "payer",
      confirmationRef: "preview",
    };
    expect(scopedSandboxCreateRequestSchema.parse(create)).toEqual(create);
    expect(
      scopedSandboxCreateRequestSchema.safeParse({
        ...create,
        confirmationRef: undefined,
      }).success,
    ).toBe(false);
    expect(
      scopedSandboxCreateRequestSchema.safeParse({
        ...create,
        request: {
          ...request,
          environmentId: "env_00000000000000000000000001",
        },
      }).success,
    ).toBe(false);
    const stale = {
      operationId: operation.operationId,
      kind: "stalePreview",
      changed: ["payer"],
    };
    expect(scopedSandboxCreateResultSchema.parse(stale)).toEqual(stale);
  });

  it("parses the 202 create answer with its row", () => {
    const parsed = sandboxCreateAcceptedSchema.parse({
      sandboxId: "sbx_1",
      hostId: SANDBOX_VIEW.hostId,
      sandbox: { ...SANDBOX_VIEW, state: "creating" },
    });
    expect(parsed.sandbox.state).toBe("creating");
    expect(scopedSandboxCreateResultSchema.parse(parsed)).toEqual(parsed);
  });

  it("reads each typed refusal body", () => {
    expect(
      sandboxRefusalBodySchema.parse({
        code: "shape_not_offered",
        reason: "memory-per-cpu-out-of-range",
      }).reason,
    ).toBe("memory-per-cpu-out-of-range");
    const gate = sandboxRefusalBodySchema.parse({
      code: "insufficient_credit",
      reason: "denied",
      requiredMc: 120,
      newRateMcPerHour: 120,
      currentAwakeBurnMcPerHour: 60,
      balanceMc: 50,
      shortfallMc: 70,
      creditSource: "team-allowance",
    });
    expect(gate.shortfallMc).toBe(70);
    expect(gate.creditSource).toBe("team-allowance");
    expect(gate.currentAwakeBurnMcPerHour).toBe(60);
    expect(
      sandboxRefusalBodySchema.parse({
        code: "verb_not_available",
        verb: "resume",
      }).code,
    ).toBe("verb_not_available");
    expect(
      sandboxRefusalBodySchema.parse({
        code: "sandbox_transition_conflict",
        sandboxId: null,
        state: null,
      }).code,
    ).toBe("sandbox_transition_conflict");
  });

  describe("frozenAt, guestConfigured and guestConfigFailureReason", () => {
    // SANDBOX_VIEW above is the older server's body: none of the three.
    const WITH_FIELDS = {
      ...SANDBOX_VIEW,
      state: "suspended",
      frozen: true,
      frozenAt: 1_791_000_020_000,
      guestConfigured: false,
      guestConfigFailureReason: "broker unreachable",
    };

    it("reads an older server's body as three nulls, never a failure", () => {
      const parsed = sandboxListResponseSchema.parse({
        sandboxes: [SANDBOX_VIEW],
      });
      expect(parsed.sandboxes[0]?.frozenAt).toBeNull();
      expect(parsed.sandboxes[0]?.guestConfigured).toBeNull();
      expect(parsed.sandboxes[0]?.guestConfigFailureReason).toBeNull();
    });

    it("reads a newer server's body with the values it carries", () => {
      const parsed = sandboxListResponseSchema.parse({
        sandboxes: [WITH_FIELDS],
      });
      expect(parsed.sandboxes[0]?.frozenAt).toBe(1_791_000_020_000);
      expect(parsed.sandboxes[0]?.guestConfigured).toBe(false);
      expect(parsed.sandboxes[0]?.guestConfigFailureReason).toBe(
        "broker unreachable",
      );
    });

    it("keeps explicit nulls as nulls", () => {
      const parsed = sandboxListResponseSchema.parse({
        sandboxes: [
          {
            ...SANDBOX_VIEW,
            frozenAt: null,
            guestConfigured: null,
            guestConfigFailureReason: null,
          },
        ],
      });
      expect(parsed.sandboxes[0]?.frozenAt).toBeNull();
      expect(parsed.sandboxes[0]?.guestConfigured).toBeNull();
    });

    it("parses the same two shapes inside the 202 create answer", () => {
      expect(
        sandboxCreateAcceptedSchema.safeParse({
          sandboxId: "sbx_1",
          hostId: SANDBOX_VIEW.hostId,
          sandbox: SANDBOX_VIEW,
        }).success,
      ).toBe(true);
      expect(
        sandboxCreateAcceptedSchema.safeParse({
          sandboxId: "sbx_1",
          hostId: SANDBOX_VIEW.hostId,
          sandbox: WITH_FIELDS,
        }).success,
      ).toBe(true);
    });

    it("still refuses a field of the wrong type", () => {
      for (const bad of [
        { frozenAt: "yesterday" },
        { guestConfigured: "no" },
        { guestConfigFailureReason: 12 },
      ]) {
        expect(
          sandboxListResponseSchema.safeParse({
            sandboxes: [{ ...WITH_FIELDS, ...bad }],
          }).success,
        ).toBe(false);
      }
    });

    it("keeps the retention the day-30 job destroys a frozen row at", () => {
      expect(SANDBOX_FROZEN_RETENTION_DAYS).toBe(30);
    });
  });
});

describe("Automations pods", () => {
  const POD = { sandbox: SANDBOX_VIEW, ordinal: 0, liveShells: 2, headroom: 6 };

  it("defaults pods to an empty list when a server from before the pod list sends none", () => {
    const parsed = sandboxAutomationResponseSchema.parse({
      available: true,
      sandbox: null,
    });
    expect(parsed.pods).toEqual([]);
    expect(parsed.available).toBe(true);
    expect(parsed.sandbox).toBeNull();
  });

  it("parses a pod with its slot, live shells and headroom", () => {
    const parsed = sandboxAutomationResponseSchema.parse({
      available: true,
      sandbox: null,
      pods: [POD, { ...POD, ordinal: 1, liveShells: 8, headroom: 0 }],
    });
    expect(parsed.pods).toHaveLength(2);
    expect(parsed.pods[0]?.sandbox.id).toBe("sbx_1");
    expect(parsed.pods[0]?.ordinal).toBe(0);
    expect(parsed.pods[0]?.liveShells).toBe(2);
    expect(parsed.pods[0]?.headroom).toBe(6);
    expect(parsed.pods[1]?.headroom).toBe(0);
  });

  it("parses a single pod through its own schema", () => {
    expect(sandboxPodSchema.parse(POD).ordinal).toBe(0);
  });

  it("refuses a negative headroom, live-shell count or ordinal, and a fractional ordinal", () => {
    for (const bad of [
      { headroom: -1 },
      { liveShells: -1 },
      { ordinal: -1 },
      { ordinal: 1.5 },
    ]) {
      expect(sandboxPodSchema.safeParse({ ...POD, ...bad }).success).toBe(
        false,
      );
      expect(
        sandboxAutomationResponseSchema.safeParse({
          available: true,
          sandbox: null,
          pods: [{ ...POD, ...bad }],
        }).success,
      ).toBe(false);
    }
  });

  it("refuses a pod with no row", () => {
    const { sandbox: _omitted, ...withoutRow } = POD;
    expect(sandboxPodSchema.safeParse(withoutRow).success).toBe(false);
  });
});

describe("refusal body message", () => {
  it("reads a refusal that carries a server-composed message", () => {
    const parsed = sandboxRefusalBodySchema.parse({
      code: SANDBOX_REFUSAL_CODE_TEAM_PODS_FULL,
      message: "Every pod of Alpha is full. Ask an admin to add one.",
    });
    expect(parsed.code).toBe("team_pods_full");
    expect(parsed.message).toBe(
      "Every pod of Alpha is full. Ask an admin to add one.",
    );
  });

  it("reads a refusal with no message, and one whose message is null", () => {
    expect(
      sandboxRefusalBodySchema.parse({ code: "sandbox_busy" }).message,
    ).toBeUndefined();
    expect(
      sandboxRefusalBodySchema.parse({ code: "sandbox_busy", message: null })
        .message,
    ).toBeNull();
  });

  it("refuses a message that is not a string", () => {
    expect(
      sandboxRefusalBodySchema.safeParse({ code: "sandbox_busy", message: 3 })
        .success,
    ).toBe(false);
  });
});

describe("sandboxNoRoomMessage", () => {
  it.each([
    [
      SANDBOX_START_SLOT_UNAVAILABLE,
      "No room to start this sandbox right now. Its files are safe.",
    ],
    [
      SANDBOX_RESUME_SLOT_UNAVAILABLE,
      "No room to start this sandbox right now. Its files are safe.",
    ],
    ["start:provider-timeout", null],
    [null, null],
    [undefined, null],
  ])("formats %s", (failureCode, expected) => {
    expect(sandboxNoRoomMessage(failureCode)).toBe(expected);
  });
});

describe("sandboxFilesStillSavingMessage and sandboxWakeUnansweredMessage", () => {
  const FILES_STILL_SAVING =
    "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.";
  const WAKE_UNANSWERED =
    "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.";

  it.each([
    [SANDBOX_START_SLOT_UNAVAILABLE, true, FILES_STILL_SAVING],
    [SANDBOX_RESUME_SLOT_UNAVAILABLE, true, FILES_STILL_SAVING],
    [SANDBOX_START_SLOT_UNAVAILABLE, false, null],
    [SANDBOX_RESUME_SLOT_UNAVAILABLE, false, null],
    [SANDBOX_START_UNANSWERED, true, null],
    ["start:provider-timeout", true, null],
    [null, true, null],
    [undefined, true, null],
  ] as const)(
    "formats files-still-saving for %s (flag: %s)",
    (failureCode, filesStillSaving, expected) => {
      expect(
        sandboxFilesStillSavingMessage(failureCode, filesStillSaving),
      ).toBe(expected);
    },
  );

  it.each([
    [SANDBOX_START_UNANSWERED, WAKE_UNANSWERED],
    [SANDBOX_RESUME_UNANSWERED, WAKE_UNANSWERED],
    [SANDBOX_START_SLOT_UNAVAILABLE, null],
    ["suspend-unanswered", null],
    [null, null],
    [undefined, null],
  ] as const)("formats unanswered wake for %s", (failureCode, expected) => {
    expect(sandboxWakeUnansweredMessage(failureCode)).toBe(expected);
  });
});

describe("filesStillSaving on operations, cost history and refusal bodies", () => {
  const OPERATION = {
    at: 1_791_000_020_000,
    fromState: "stopped",
    state: "stopped",
    cause: "wake",
    outcomeCause: "failure",
    outcomeDetail: SANDBOX_START_SLOT_UNAVAILABLE,
    actor: null,
    gesture: null,
  };
  const COST = {
    sandboxId: "sbx_1",
    currentRateMillicreditsPerHour: 2,
    state: "stopped",
    frozen: false,
    charged: {
      computeMillicredits: 300,
      storageMillicredits: 4,
      sinceCreatedAt: 1_791_000_000_000,
    },
    pendingMillicredits: 0,
    segments: [],
  };

  it("preserves filesStillSaving: true and leaves older operations without it undefined", () => {
    const savingRow = sandboxSummarySchema.parse({
      ...SANDBOX_VIEW,
      state: "stopped",
      operation: { ...OPERATION, filesStillSaving: true },
    });
    const plainRow = sandboxSummarySchema.parse({
      ...SANDBOX_VIEW,
      state: "stopped",
      operation: OPERATION,
    });
    expect(savingRow.operation?.filesStillSaving).toBe(true);
    expect(plainRow.operation?.filesStillSaving).toBeUndefined();

    const cost = sandboxCostSchema.parse({
      ...COST,
      history: [
        {
          ...OPERATION,
          filesStillSaving: true,
          untilAt: null,
          millicredits: 2,
        },
        { ...OPERATION, untilAt: 1_791_000_030_000, millicredits: 4 },
      ],
    });
    expect(cost.history).toHaveLength(2);
    expect(cost.history[0]?.filesStillSaving).toBe(true);
    expect(cost.history[1]?.filesStillSaving).toBeUndefined();
  });

  it.each([false, "yes", 1, null])(
    "drops invalid filesStillSaving %j without failing the summary operation or cost history",
    (badFlag) => {
      const row = sandboxSummarySchema.parse({
        ...SANDBOX_VIEW,
        state: "stopped",
        operation: { ...OPERATION, filesStillSaving: badFlag },
      });
      expect(row.operation?.outcomeDetail).toBe(SANDBOX_START_SLOT_UNAVAILABLE);
      expect(row.operation?.filesStillSaving).toBeUndefined();

      const cost = sandboxCostSchema.parse({
        ...COST,
        history: [
          {
            ...OPERATION,
            filesStillSaving: badFlag,
            untilAt: null,
            millicredits: 2,
          },
        ],
      });
      expect(cost.history).toHaveLength(1);
      expect(cost.history[0]?.outcomeDetail).toBe(
        SANDBOX_START_SLOT_UNAVAILABLE,
      );
      expect(cost.history[0]?.filesStillSaving).toBeUndefined();
    },
  );

  it("reads sandbox.operation.filesStillSaving on a refusal, accepts an absent sandbox, and drops a malformed sandbox while keeping the refusal codes", () => {
    const withSaving = sandboxRefusalBodySchema.parse({
      code: "provider_failed",
      failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
      sandbox: { operation: { ...OPERATION, filesStillSaving: true } },
    });
    expect(withSaving.sandbox?.operation?.filesStillSaving).toBe(true);

    const withoutSandbox = sandboxRefusalBodySchema.parse({
      code: "provider_failed",
      failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
    });
    expect(withoutSandbox.sandbox).toBeUndefined();

    for (const malformed of [
      "not-an-object",
      { operation: "not-an-operation" },
      { operation: { ...OPERATION, state: "unknown-state" } },
    ]) {
      const parsed = sandboxRefusalBodySchema.parse({
        code: "provider_failed",
        failureCode: SANDBOX_START_SLOT_UNAVAILABLE,
        sandbox: malformed,
      });
      expect(parsed.code).toBe("provider_failed");
      expect(parsed.failureCode).toBe(SANDBOX_START_SLOT_UNAVAILABLE);
      expect(parsed.sandbox).toBeUndefined();
    }
  });
});

describe("sandboxSupportReference", () => {
  it.each([
    ["create:kube-create-service-account", "SBX-0412"],
    ["resume", "SBX-0507"],
    ["destroy:provider-delete", "SBX-0801"],
    ["wake-timeout:attaching", "SBX-0511"],
    ["envelope-delivery:x", "SBX-0520"],
    ["firecracker-node-template-mismatch", "SBX-0512"],
    ["start:firecracker-node-template-mismatch", "SBX-0512"],
    ["resume:firecracker-node-template-mismatch", "SBX-0512"],
  ])("maps %s to %s by its class", (code, reference) => {
    expect(sandboxSupportReference(code)).toBe(reference);
  });

  it("is null for a code of no listed class and for no code", () => {
    expect(sandboxSupportReference("kube-thing")).toBeNull();
    expect(sandboxSupportReference("nostage:create")).toBeNull();
    expect(sandboxSupportReference(null)).toBeNull();
  });
});

describe("capacity wait on the sandbox summary", () => {
  it("reads a row without the new keys as no wait", () => {
    const parsed = sandboxSummarySchema.parse(SANDBOX_VIEW);
    expect(parsed.capacityWait).toBeUndefined();
    expect(parsed.wakeOperationId).toBeUndefined();
    expect(parsed.capacityWaitSupported).toBeUndefined();
  });

  it("keeps a queued wait with its operation id and start time", () => {
    const parsed = sandboxSummarySchema.parse({
      ...SANDBOX_VIEW,
      state: "starting",
      capacityWait: { operationId: OPERATION_ID, since: 1_791_000_020_000 },
      wakeOperationId: OPERATION_ID,
      capacityWaitSupported: true,
    });
    expect(parsed.capacityWait).toEqual({
      operationId: OPERATION_ID,
      since: 1_791_000_020_000,
    });
    expect(parsed.wakeOperationId).toBe(OPERATION_ID);
    expect(parsed.capacityWaitSupported).toBe(true);
  });

  it("keeps wakeOperationId alone while a wake is active without a wait", () => {
    const parsed = sandboxSummarySchema.parse({
      ...SANDBOX_VIEW,
      wakeOperationId: OPERATION_ID,
    });
    expect(parsed.wakeOperationId).toBe(OPERATION_ID);
    expect(parsed.capacityWait).toBeUndefined();
  });

  it.each([
    { operationId: "not-a-uuid", since: 1 },
    { operationId: OPERATION_ID, since: "now" },
    { operationId: OPERATION_ID },
  ])("drops an unreadable wait %j and keeps the row", (capacityWait) => {
    const parsed = sandboxSummarySchema.parse({
      ...SANDBOX_VIEW,
      capacityWait,
    });
    expect(parsed.capacityWait).toBeUndefined();
    expect(parsed.id).toBe("sbx_1");
  });

  it("drops a non-UUID wakeOperationId and a capacityWaitSupported other than true", () => {
    const parsed = sandboxSummarySchema.parse({
      ...SANDBOX_VIEW,
      wakeOperationId: "op-1",
      capacityWaitSupported: false,
    });
    expect(parsed.wakeOperationId).toBeUndefined();
    expect(parsed.capacityWaitSupported).toBeUndefined();
  });

  it("keeps the new keys per row in a list", () => {
    const list = sandboxListResponseSchema.parse({
      sandboxes: [
        SANDBOX_VIEW,
        {
          ...SANDBOX_VIEW,
          id: "sbx_2",
          state: "resuming",
          wakeOperationId: OPERATION_ID,
          capacityWait: { operationId: OPERATION_ID, since: 5 },
          capacityWaitSupported: true,
        },
      ],
    });
    expect(list.sandboxes[0]?.capacityWait).toBeUndefined();
    expect(list.sandboxes[1]?.capacityWait?.operationId).toBe(OPERATION_ID);
  });
});

describe("a cancelled capacity wait as a terminal operation", () => {
  it.each([true, false])(
    "keeps the cancellation marker with operation enrichment %s",
    (enriched) => {
      const row = sandboxSummarySchema.parse({
        ...SANDBOX_VIEW,
        state: "stopped",
        wakeOperationId: OPERATION_ID,
        failureCode: "capacity-wait-cancelled",
        operation: enriched
          ? {
              at: 1_791_000_020_000,
              fromState: "stopped",
              state: "stopped",
              cause: "wake",
              outcomeCause: "failure",
              outcomeDetail: "capacity-wait-cancelled",
              actor: null,
              gesture: null,
            }
          : null,
      });
      expect(row.failureCode).toBe(SANDBOX_CAPACITY_WAIT_CANCELLED);
      expect(row.operation?.outcomeDetail).toBe(
        enriched ? row.failureCode : undefined,
      );
    },
  );
});

describe("sandbox cancel-wake wire", () => {
  it("accepts a request naming a UUID operation", () => {
    const request: SandboxCancelWakeRequest =
      sandboxCancelWakeRequestSchema.parse({ operationId: OPERATION_ID });
    expect(request).toEqual({ operationId: OPERATION_ID });
  });

  it.each([
    {},
    { operationId: "" },
    { operationId: "op-1" },
    { operationId: 7 },
  ])("refuses the request %j", (body) => {
    expect(sandboxCancelWakeRequestSchema.safeParse(body).success).toBe(false);
  });

  it("reads the cancelled outcome", () => {
    const response: SandboxCancelWakeResponse =
      sandboxCancelWakeResponseSchema.parse({ outcome: "cancelled" });
    expect(response.outcome).toBe("cancelled");
  });

  it.each([{}, { outcome: "claimed" }, { outcome: "" }])(
    "refuses the response %j",
    (body) => {
      expect(sandboxCancelWakeResponseSchema.safeParse(body).success).toBe(
        false,
      );
    },
  );
});
