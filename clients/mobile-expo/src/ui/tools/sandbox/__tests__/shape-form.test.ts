import type {
  SandboxCatalogueProvider,
  SandboxShapeRung,
} from "@traycer/protocol/host/sandbox-control";
import { describe, expect, it } from "vitest";
import type { StageShape } from "@/lib/sandboxes/sandbox-stage-model";
import { formOf, readForm, rungOf, sizeOptions } from "../shape-form";

const fixed: SandboxShapeRung = {
  cpus: 2,
  memoryMb: 4096,
  diskMb: 20480,
  default: true,
};
const growing: SandboxShapeRung = {
  cpus: 4,
  memoryMb: 8192,
  diskMb: 30720,
  default: false,
  grows: { cpus: 8, memoryMb: 16384 },
};

function provider(
  shapes: SandboxCatalogueProvider["shapes"],
): SandboxCatalogueProvider {
  return {
    provider: "example",
    os: ["linux"],
    shape: {
      cpuMin: 1,
      cpuMax: 8,
      cpuStep: 1,
      memoryPerCpuMinMb: 1024,
      memoryPerCpuMaxMb: 8192,
      memoryMinMb: 1024,
      memoryMaxMb: 32768,
      memoryStepMb: 1024,
      diskMinMb: 10240,
      diskMaxMb: 102400,
      diskDefaultMb: 20480,
    },
    shapes,
    suspendFidelity: "memory",
    stoppedStorage: "disk",
    wakeClass: "fast",
    dockerInGuest: false,
    creatable: true,
    notCreatableReason: null,
    regions: [],
  };
}

const stored: StageShape = {
  os: "linux",
  cpus: 2,
  memoryMb: 4096,
  diskMb: 40960,
  region: "region-1",
  idleMinutes: 90,
  destroyAfterRestingMinutes: 2880,
};

describe("formOf and readForm", () => {
  it("keeps a stored free shape", () => {
    const offered = provider(null);
    const form = formOf(stored, "box", offered);
    expect(readForm(form, offered).shape).toEqual(stored);
  });

  it("keeps a stored listed shape with a resized growing disk", () => {
    const offered = provider([fixed, growing]);
    const shape = { ...stored, cpus: 4, memoryMb: 8192 };
    const form = formOf(shape, "box", offered);
    expect(readForm(form, offered).shape).toEqual(shape);
  });

  it.each([
    ["cpus", { cpus: "" }, "cpus"],
    ["cpus", { cpus: "99" }, "cpus"],
    ["memory", { memoryGb: "" }, "memory"],
    ["memory", { memoryGb: "999" }, "memory"],
    ["disk", { diskGb: "" }, "disk"],
    ["disk", { diskGb: "5000" }, "disk"],
  ])("refuses a bad %s value %o on its own field", (_, patch, field) => {
    const offered = provider(null);
    const form = { ...formOf(stored, "box", offered), ...patch };
    const { shape, problems } = readForm(form, offered);
    expect(shape).toBeNull();
    expect(
      Object.entries(problems)
        .filter(([, problem]) => problem !== null)
        .map(([name]) => name),
    ).toEqual([field]);
  });

  it("opens a stored idle of 0 as an empty field", () => {
    const offered = provider(null);
    const form = formOf({ ...stored, idleMinutes: 0 }, "box", offered);
    expect(form.idle).toEqual({ value: "", unit: "minutes" });
    expect(readForm(form, offered).shape).toBeNull();
  });
});

describe("sizeOptions and rungOf", () => {
  const offered = provider([fixed, growing]);

  it("offers the growing size at the drafted disk, else at its listed one", () => {
    const disks = (draft: string) =>
      sizeOptions(offered, [fixed, growing], null, draft).map(
        (option) => option.diskGb,
      );
    expect(disks("50")).toEqual(["20", "50"]);
    expect(disks("")).toEqual(["20", "30"]);
  });

  it("keeps an invalid drafted disk while the growing size is selected", () => {
    const options = sizeOptions(offered, [fixed, growing], growing, "5000");
    expect(options[1].diskGb).toBe("5000");
  });

  it("finds the rung a form names", () => {
    const form = formOf(stored, "box", offered);
    expect(
      rungOf({ ...form, cpus: "4", memoryGb: "8" }, [fixed, growing]),
    ).toBe(growing);
    expect(rungOf({ ...form, cpus: "3" }, [fixed, growing])).toBeNull();
  });
});
