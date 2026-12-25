import type {
  SandboxCatalogue,
  SandboxCatalogueProvider,
  SandboxOs,
  SandboxShapeRung,
} from "@traycer/protocol/host/sandbox-control";
import {
  roundSandboxShape,
  sandboxShapeProblem,
} from "@/lib/sandboxes/sandbox-pricing";
import {
  sandboxPeriodDraft,
  sandboxPeriodMinutes,
  sandboxPeriodRefusal,
  type SandboxPeriodDraft,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  selectableStageRungs,
  stageProviderFor,
  stageProviderForShape,
  stageQuotedSize,
  stageRungForSize,
  type StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import { diskOutOfRangeLine } from "@/lib/sandboxes/sandbox-strings";

// The rules of the reference's shape sheet (`sandbox-shape-sheet.tsx`), which
// keeps them private to its dialog.

export const MB_PER_GIB = 1024;

export interface ShapeForm {
  readonly name: string;
  readonly os: SandboxOs;
  readonly cpus: string;
  readonly memoryGb: string;
  readonly diskGb: string;
  /** Disk to restore after a fixed size uses its listed disk. */
  readonly growingDiskGb: string;
  readonly region: string;
  readonly idle: SandboxPeriodDraft;
  readonly resting: SandboxPeriodDraft;
}

/** Idle has no never, so a stored `0` opens as an empty number to fill in. */
function idleDraft(idleMinutes: number): SandboxPeriodDraft {
  const draft = sandboxPeriodDraft(idleMinutes);
  return draft.unit === "never" ? { value: "", unit: "minutes" } : draft;
}

export function formOf(
  shape: StageShape,
  name: string,
  provider: SandboxCatalogueProvider,
): ShapeForm {
  const size = stageQuotedSize(provider, shape)?.shape;
  return {
    name,
    os: shape.os,
    cpus: String(size?.cpus ?? shape.cpus),
    memoryGb: String((size?.memoryMb ?? shape.memoryMb) / MB_PER_GIB),
    diskGb: size === undefined ? "" : String(size.diskMb / MB_PER_GIB),
    growingDiskGb: "",
    region: shape.region,
    idle: idleDraft(shape.idleMinutes),
    resting: sandboxPeriodDraft(shape.destroyAfterRestingMinutes),
  };
}

export function rungFields(
  rung: SandboxShapeRung,
): Pick<ShapeForm, "cpus" | "memoryGb" | "diskGb"> {
  return {
    cpus: String(rung.cpus),
    memoryGb: String(rung.memoryMb / MB_PER_GIB),
    diskGb: String(rung.diskMb / MB_PER_GIB),
  };
}

function diskProblem(bounds: SandboxCatalogueProvider["shape"]): string {
  return diskOutOfRangeLine(
    bounds.diskMinMb / MB_PER_GIB,
    bounds.diskMaxMb / MB_PER_GIB,
  );
}

/** A blank disk reads as 0, which every positive minimum refuses. */
function diskOfForm(
  diskGbInput: string,
  provider: SandboxCatalogueProvider,
): { readonly diskMb: number } | { readonly problem: string } {
  const diskGb = Number(diskGbInput);
  const diskMb = diskGb * MB_PER_GIB;
  if (
    !Number.isInteger(diskGb) ||
    diskMb < provider.shape.diskMinMb ||
    diskMb > provider.shape.diskMaxMb
  )
    return { problem: diskProblem(provider.shape) };
  return { diskMb };
}

export function rungKey(rung: SandboxShapeRung): string {
  const kind = rung.grows === undefined ? "fixed" : "growing";
  return `${rung.cpus}:${rung.memoryMb}:${rung.diskMb}:${kind}`;
}

export interface SizeOption {
  readonly rung: SandboxShapeRung;
  readonly diskGb: string;
}

/** The sizes whose proposed disk can select them. */
export function sizeOptions(
  provider: SandboxCatalogueProvider,
  shapes: readonly SandboxShapeRung[],
  selected: SandboxShapeRung | null,
  growingDiskGb: string,
): readonly SizeOption[] {
  // An active growing input keeps its draft disk while it is invalid.
  const useGrowingDisk =
    selected?.grows !== undefined ||
    "diskMb" in diskOfForm(growingDiskGb, provider);
  const growingDiskMb = Number(growingDiskGb) * MB_PER_GIB;
  const options: SizeOption[] = [];
  // A duplicate listed geometry can still offer a distinct resized request.
  for (const rung of new Set([...selectableStageRungs(shapes), ...shapes])) {
    if (
      rung.grows !== undefined &&
      useGrowingDisk &&
      stageRungForSize(shapes, { ...rung, diskMb: growingDiskMb }) === rung
    )
      options.push({ rung, diskGb: growingDiskGb });
    else if (stageRungForSize(shapes, rung) === rung)
      options.push({ rung, diskGb: String(rung.diskMb / MB_PER_GIB) });
  }
  return options;
}

export function rungOf(
  form: ShapeForm,
  shapes: readonly SandboxShapeRung[],
): SandboxShapeRung | null {
  return stageRungForSize(shapes, {
    cpus: Number(form.cpus),
    memoryMb: Math.round(Number(form.memoryGb) * MB_PER_GIB),
    diskMb: Number(form.diskGb) * MB_PER_GIB,
  });
}

type FormSize = Pick<StageShape, "cpus" | "memoryMb" | "diskMb">;

/** Why each value is refused, for the line under its own field. */
export interface SizeProblems {
  readonly size: string | null;
  readonly cpus: string | null;
  readonly memory: string | null;
  readonly disk: string | null;
}

interface SizeReading {
  readonly size: FormSize | null;
  readonly problems: SizeProblems;
}

const NO_PROBLEMS: SizeProblems = {
  size: null,
  cpus: null,
  memory: null,
  disk: null,
};

function listedSize(
  form: ShapeForm,
  provider: SandboxCatalogueProvider,
  rung: SandboxShapeRung | null,
): SizeReading {
  if (rung === null)
    return { size: null, problems: { ...NO_PROBLEMS, size: "Pick a size." } };
  const { cpus, memoryMb } = rung;
  if (rung.grows === undefined)
    return {
      size: { cpus, memoryMb, diskMb: rung.diskMb },
      problems: NO_PROBLEMS,
    };
  const disk = diskOfForm(form.diskGb, provider);
  return "problem" in disk
    ? { size: null, problems: { ...NO_PROBLEMS, disk: disk.problem } }
    : { size: { cpus, memoryMb, diskMb: disk.diskMb }, problems: NO_PROBLEMS };
}

function freeSize(
  form: ShapeForm,
  provider: SandboxCatalogueProvider,
): SizeReading {
  const bounds = provider.shape;
  const requested = {
    cpus: Number(form.cpus),
    memoryMb: Math.round(Number(form.memoryGb) * MB_PER_GIB),
  };
  // One sentence for the pair: about the vCPU when that is out of bounds,
  // else about the memory.
  const problem = sandboxShapeProblem(bounds, requested);
  const cpusOffered =
    requested.cpus >= bounds.cpuMin && requested.cpus <= bounds.cpuMax;
  const diskMb = Math.round(Number(form.diskGb) * MB_PER_GIB);
  const diskOffered = diskMb >= bounds.diskMinMb && diskMb <= bounds.diskMaxMb;
  const problems: SizeProblems = {
    size: null,
    cpus: cpusOffered ? null : problem,
    memory: cpusOffered ? problem : null,
    disk: diskOffered ? null : diskProblem(bounds),
  };
  if (problem !== null || !diskOffered) return { size: null, problems };
  const rounded = roundSandboxShape(bounds, requested);
  return {
    size: {
      cpus: rounded.cpus,
      memoryMb: rounded.memoryMb,
      diskMb: diskMb === bounds.diskDefaultMb ? null : diskMb,
    },
    problems,
  };
}

/** The form's shape, `null` while any value is refused, and why. */
export function readForm(
  form: ShapeForm,
  provider: SandboxCatalogueProvider,
): { readonly shape: StageShape | null; readonly problems: SizeProblems } {
  const { size, problems } =
    provider.shapes === null
      ? freeSize(form, provider)
      : listedSize(form, provider, rungOf(form, provider.shapes));
  const idleMinutes = sandboxPeriodMinutes(form.idle);
  const offered =
    size !== null &&
    idleMinutes !== null &&
    sandboxPeriodRefusal("idle", form.idle) === null &&
    sandboxPeriodRefusal("resting", form.resting) === null;
  return {
    shape: offered
      ? {
          os: form.os,
          ...size,
          region: form.region,
          idleMinutes,
          destroyAfterRestingMinutes: sandboxPeriodMinutes(form.resting),
        }
      : null,
    problems,
  };
}

export function providerOf(
  catalogue: SandboxCatalogue,
  initial: StageShape,
  os: SandboxOs,
): SandboxCatalogueProvider | null {
  return (
    (os === initial.os ? stageProviderForShape(catalogue, initial) : null) ??
    stageProviderFor(catalogue, os)
  );
}

/** The shape with its disk named; `null` is the catalogue's own default. */
export function withNamedDisk(
  shape: StageShape,
  provider: SandboxCatalogueProvider,
): StageShape {
  const quoted = stageQuotedSize(provider, shape);
  return quoted === null ? shape : { ...shape, diskMb: quoted.shape.diskMb };
}

/** Every system some creatable provider offers, in catalogue order. */
export function offeredSystems(
  catalogue: SandboxCatalogue,
): readonly SandboxOs[] {
  const seen = new Set<SandboxOs>();
  for (const provider of catalogue.providers)
    if (provider.creatable && provider.regions.length > 0)
      for (const os of provider.os) seen.add(os);
  return [...seen];
}
