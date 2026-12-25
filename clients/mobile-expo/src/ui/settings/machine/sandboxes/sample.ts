import type {
  SandboxCatalogue,
  SandboxCost,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";

const HOUR = 3_600_000;
const now = Date.now();

function cost(
  sandboxId: string,
  state: "awake" | "suspended",
  rate: number,
  today: number,
): SandboxCost {
  return {
    sandboxId,
    currentRateMillicreditsPerHour: rate,
    state,
    frozen: false,
    charged: {
      computeMillicredits: today * 6,
      storageMillicredits: today,
      sinceCreatedAt: now - 48 * HOUR,
    },
    pendingMillicredits: 0,
    segments: [],
    todayMillicredits: today,
    todayAwakeMs: state === "awake" ? HOUR : 0,
    history: [],
    keptFilesMillicredits: null,
  };
}

export const sampleCosts: UserSandboxCost = {
  sandboxes: [
    cost("sample-build", "awake", 120_000, 240_000),
    cost("sample-nightly", "suspended", 2_000, 12_000),
  ],
  awakeBurnMillicreditsPerHour: 120_000,
  todayYoursMillicredits: 252_000,
  todayByEnvironment: [],
};

const price = (awakeMc: number) => ({
  awakeMc,
  suspendedMc: 2_000,
  stoppedMc: 1_000,
});

export const sampleCatalogue: SandboxCatalogue = {
  providers: [
    {
      provider: "sample",
      os: ["linux"],
      shape: {
        cpuMin: 2,
        cpuMax: 8,
        cpuStep: 2,
        memoryPerCpuMinMb: 1024,
        memoryPerCpuMaxMb: 8192,
        memoryMinMb: 4096,
        memoryMaxMb: 16_384,
        memoryStepMb: 1024,
        diskMinMb: 20_480,
        diskMaxMb: 102_400,
        diskDefaultMb: 40_960,
      },
      shapes: [
        { cpus: 2, memoryMb: 4096, diskMb: 40_960, default: false },
        { cpus: 4, memoryMb: 8192, diskMb: 40_960, default: true },
      ],
      suspendFidelity: "memory",
      stoppedStorage: "disk",
      wakeClass: "fast",
      dockerInGuest: true,
      creatable: true,
      notCreatableReason: null,
      regions: [
        {
          id: "us",
          label: "US East",
          fromPriceMcPerHour: price(60_000),
          pricing: null,
          shapePrices: [
            {
              cpus: 2,
              memoryMb: 4096,
              diskMb: 40_960,
              priceMcPerHour: price(60_000),
            },
            {
              cpus: 4,
              memoryMb: 8192,
              diskMb: 40_960,
              priceMcPerHour: price(120_000),
            },
          ],
        },
      ],
    },
  ],
};
