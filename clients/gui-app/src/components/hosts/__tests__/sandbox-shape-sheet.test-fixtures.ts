import {
  durationSentence,
  READY_SENTENCE,
  readinessCatalogue,
  servedMinutes,
} from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import {
  AUTO_SIZING_RUNGS,
  autoSizingAlternateRegion,
  autoSizingCatalogue,
  autoSizingCatalogueWithRegions,
  autoSizingListedNoRatesCatalogue,
  autoSizingScalarNoRatesCatalogue,
} from "@/lib/sandboxes/__tests__/sandbox-auto-sizing-fixture";
import type { StageSize } from "@/lib/sandboxes/sandbox-stage-model";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type {
  SandboxCatalogue,
  SandboxShapeRung,
} from "@traycer/protocol/host/sandbox-control";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import {
  SANDBOXES_CANT_BE_CREATED,
  USE_THESE_SETTINGS,
} from "@/lib/sandboxes/sandbox-strings";
import { screen, within } from "@testing-library/react";
import { expect } from "vitest";

export const NO_DESKTOP_ON_WINDOWS = "No desktop or Computer Use on Windows.";
export const GROWS_LINE = "Grows to 16 vCPU · 64 GB";

/** A Size option's text: the size, what it grows to or its disk, and its price. */
export function sizeOption(
  size: string,
  detail: string | null,
  price: string | null,
): string {
  return [size, detail, price].filter((part) => part !== null).join("");
}

export function diskField(): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("spinbutton", { name: "Disk" });
}

export function periodField(label: string): HTMLInputElement {
  return screen.getByRole<HTMLInputElement>("textbox", { name: label });
}

export function expectPeriod(label: string, value: string, unit: string): void {
  expect(periodField(label).value).toBe(value);
  expect(
    screen.getByRole("combobox", { name: `${label} unit` }).textContent,
  ).toBe(unit);
}

/** The figure in one cell of the cost strip. */
export function costValue(label: "Awake" | "Asleep" | "Paid from"): Element {
  const strip = screen.getByRole("group", { name: "What it costs" });
  const value = within(strip).getByText(label).nextElementSibling;
  if (value === null) throw new Error(`Expected a figure under ${label}`);
  return value;
}

/** A cost cell's label, figure and note, as one string. */
export function costCell(label: "Awake" | "Asleep" | "Paid from"): string {
  return costValue(label).parentElement?.textContent ?? "";
}

export const CATALOGUE: SandboxCatalogue = {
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
        diskStepMb: 1024,
        diskMaxMb: 102400,
        diskDefaultMb: 20480,
      },
      suspendFidelity: "memory",
      stoppedStorage: "snapshot",
      wakeClass: "resume",
      shapes: null,
      dockerInGuest: true,
      creatable: true,
      notCreatableReason: null,
      regions: [
        {
          id: "us-east",
          label: "US East",
          fromPriceMcPerHour: { awakeMc: 80, suspendedMc: 4, stoppedMc: 2 },
          pricing: null,
        },
      ],
    },
  ],
};

const SETTLED = { isSuccess: true, isFetching: false };
export const state = {
  catalogueInUse: CATALOGUE,
  readinessState: SETTLED,
  readinessAsked: [] as (StageSize | null)[],
  authUser: null as AuthenticatedUser | null,
  teamBalancesMc: new Map<string, number>(),
};

export const GIB = 1024;
export const LADDER: readonly SandboxShapeRung[] = [
  { cpus: 1, memoryMb: GIB, diskMb: 10 * GIB, default: false },
  { cpus: 2, memoryMb: 4 * GIB, diskMb: 20 * GIB, default: true },
  { cpus: 4, memoryMb: 8 * GIB, diskMb: 40 * GIB, default: false },
];

export function catalogueWithShapes(): SandboxCatalogue {
  const [provider] = CATALOGUE.providers;
  return { providers: [{ ...provider, shapes: LADDER }] };
}

export function mixedLadderCatalogue(
  fixedDiskGb: number,
  providerDefaultDiskGb: number,
): SandboxCatalogue {
  const base = autoSizingCatalogue();
  const [provider] = base.providers;
  const [growingRung, fixedCandidate] = AUTO_SIZING_RUNGS;
  const fixedRung: SandboxShapeRung = {
    cpus: fixedCandidate.cpus,
    memoryMb: fixedCandidate.memoryMb,
    diskMb: fixedDiskGb * GIB,
    default: false,
  };
  return {
    ...base,
    providers: [
      {
        ...provider,
        shape: {
          ...provider.shape,
          diskDefaultMb: providerDefaultDiskGb * GIB,
        },
        shapes: [growingRung, fixedRung],
      },
    ],
  };
}

export function growingWithFixedSiblingCatalogue(input: {
  readonly fixedDiskGb: number;
  readonly fixedAwakeMc: number;
  readonly growingFirst: boolean;
}): SandboxCatalogue {
  const base = autoSizingCatalogue();
  const [provider] = base.providers;
  const [region] = provider.regions;
  const growing = AUTO_SIZING_RUNGS[0];
  const fixedGeometry = {
    cpus: growing.cpus,
    memoryMb: growing.memoryMb,
    diskMb: input.fixedDiskGb * GIB,
  };
  const fixed: SandboxShapeRung = { ...fixedGeometry, default: false };
  return {
    ...base,
    providers: [
      {
        ...provider,
        shapes: input.growingFirst ? [growing, fixed] : [fixed, growing],
        regions: [
          {
            ...region,
            shapePrices: [
              {
                ...fixedGeometry,
                priceMcPerHour: {
                  awakeMc: input.fixedAwakeMc,
                  suspendedMc: 7,
                  stoppedMc: 7,
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

export const SERVED_MS = servedMinutes(7);

/** This file's provider carrying the readiness and duration a server would serve. */
export function servedReadiness(input: {
  readonly warm: number | null;
  readonly coldCreateMeasuredMs: number | null | undefined;
}): SandboxCatalogue {
  const [served] = readinessCatalogue(input).providers;
  const [provider] = CATALOGUE.providers;
  return {
    providers: [
      {
        ...provider,
        ...(served.coldCreateMeasuredMs === undefined
          ? {}
          : { coldCreateMeasuredMs: served.coldCreateMeasuredMs }),
        readiness: served.readiness,
      },
    ],
  };
}

export {
  AUTO_SIZING_RUNGS,
  autoSizingAlternateRegion,
  autoSizingCatalogue,
  autoSizingCatalogueWithRegions,
  autoSizingListedNoRatesCatalogue,
  autoSizingScalarNoRatesCatalogue,
  durationSentence,
  READY_SENTENCE,
  teamSubscription,
  userSubscription,
  userWith,
  SANDBOXES_CANT_BE_CREATED,
  USE_THESE_SETTINGS,
};
