import {
  formatMemory,
  roundSandboxShape,
  sandboxShapeProblem,
} from "@traycer-clients/shared/sandboxes/sandbox-pricing";
import {
  defaultShapeRung,
  selectableStageRungs,
  stageProviderFor,
  stageProviderForShape,
  stageQuotedSize,
  stageRungForSize,
  type StageShape,
  type StageSize,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  sandboxPeriodDraft,
  sandboxPeriodMinutes,
  sandboxPeriodRefusal,
  type SandboxPeriodDraft,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  diskOutOfRangeLine,
  sandboxGrowthLabel,
  sentenceCase,
} from "@/lib/sandboxes/sandbox-strings";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import type {
  SandboxCatalogue,
  SandboxCatalogueProvider,
  SandboxOs,
  SandboxShapeRung,
} from "@traycer/protocol/host/sandbox-control";

export const MB_PER_GIB = 1024;

/** What is typed for a new sandbox, before any of it is checked. */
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
export function idleDraft(idleMinutes: number): SandboxPeriodDraft {
  const draft = sandboxPeriodDraft(idleMinutes);
  return draft.unit === "never" ? { value: "", unit: "minutes" } : draft;
}

export function formOf(
  shape: StageShape,
  provider: SandboxCatalogueProvider,
): ShapeForm {
  const size = stageQuotedSize(provider, shape)?.shape;
  return {
    name: stagedSandboxName(""),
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

/** The size fields of a listed shape. */
export function rungFields(
  rung: SandboxShapeRung,
): Pick<ShapeForm, "cpus" | "memoryGb" | "diskGb"> {
  return {
    cpus: String(rung.cpus),
    memoryGb: String(rung.memoryMb / MB_PER_GIB),
    diskGb: String(rung.diskMb / MB_PER_GIB),
  };
}

/** What another system starts from: its first region and its default size. */
export function fieldsForSystem(
  os: SandboxOs,
  provider: SandboxCatalogueProvider,
): Partial<ShapeForm> {
  const rung = defaultShapeRung(provider);
  return {
    os,
    region: provider.regions[0].id,
    growingDiskGb: "",
    ...(rung === null
      ? { diskGb: String(provider.shape.diskDefaultMb / MB_PER_GIB) }
      : rungFields(rung)),
  };
}

const diskProblem = ({
  diskMinMb,
  diskMaxMb,
}: SandboxCatalogueProvider["shape"]) =>
  diskOutOfRangeLine(diskMinMb / MB_PER_GIB, diskMaxMb / MB_PER_GIB);

/** The typed disk in MB; null outside the bounds. A blank field reads as 0. */
function diskOfForm(
  diskGbInput: string,
  { shape }: SandboxCatalogueProvider,
): number | null {
  const diskGb = Number(diskGbInput);
  const diskMb = diskGb * MB_PER_GIB;
  return Number.isInteger(diskGb) &&
    diskMb >= shape.diskMinMb &&
    diskMb <= shape.diskMaxMb
    ? diskMb
    : null;
}

export function rungKey(rung: SandboxShapeRung): string {
  const kind = rung.grows === undefined ? "fixed" : "growing";
  return `${rung.cpus}:${rung.memoryMb}:${rung.diskMb}:${kind}`;
}

interface FormSizeOption {
  readonly rung: SandboxShapeRung;
  readonly diskGb: string;
}

/** Only offers sizes their proposed disk can actually select. */
export function selectableFormSizes(
  provider: SandboxCatalogueProvider,
  shapes: readonly SandboxShapeRung[],
  selected: SandboxShapeRung | null,
  growingDiskGb: string,
): readonly FormSizeOption[] {
  // A growing size in use keeps its typed disk while that is refused.
  const useGrowingDisk =
    selected?.grows !== undefined ||
    diskOfForm(growingDiskGb, provider) !== null;
  const growingDiskMb = Number(growingDiskGb) * MB_PER_GIB;
  const candidates = new Set([...selectableStageRungs(shapes), ...shapes]);
  const options: FormSizeOption[] = [];
  for (const rung of candidates) {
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

export function rungOfForm(
  form: ShapeForm,
  shapes: readonly SandboxShapeRung[],
): SandboxShapeRung | null {
  return stageRungForSize(shapes, {
    cpus: Number(form.cpus),
    memoryMb: Math.round(Number(form.memoryGb) * MB_PER_GIB),
    diskMb: Number(form.diskGb) * MB_PER_GIB,
  });
}

/** Why each value is refused, for the line under its own field. */
export interface SizeProblems {
  readonly size: string | null;
  readonly cpus: string | null;
  readonly memory: string | null;
  readonly disk: string | null;
}

interface SizeReading {
  readonly size: Pick<StageShape, "cpus" | "memoryMb" | "diskMb"> | null;
  readonly problems: SizeProblems;
}

const NO_PROBLEMS: SizeProblems = {
  size: null,
  cpus: null,
  memory: null,
  disk: null,
};

function listedSizeOfForm(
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
  const diskMb = diskOfForm(form.diskGb, provider);
  return diskMb === null
    ? {
        size: null,
        problems: { ...NO_PROBLEMS, disk: diskProblem(provider.shape) },
      }
    : { size: { cpus, memoryMb, diskMb }, problems: NO_PROBLEMS };
}

function freeSizeOfForm(
  form: ShapeForm,
  { shape: bounds }: SandboxCatalogueProvider,
): SizeReading {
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
  const { cpus, memoryMb } = roundSandboxShape(bounds, requested);
  return {
    size: {
      cpus,
      memoryMb,
      diskMb: diskMb === bounds.diskDefaultMb ? null : diskMb,
    },
    problems,
  };
}

/** The form's shape, null while any value is refused, and its refusals. */
export function readForm(
  form: ShapeForm,
  provider: SandboxCatalogueProvider,
): { readonly shape: StageShape | null; readonly problems: SizeProblems } {
  const { size, problems } =
    provider.shapes === null
      ? freeSizeOfForm(form, provider)
      : listedSizeOfForm(form, provider, rungOfForm(form, provider.shapes));
  const idleMinutes = sandboxPeriodMinutes(form.idle);
  return {
    shape:
      size !== null &&
      idleMinutes !== null &&
      sandboxPeriodRefusal("idle", form.idle) === null &&
      sandboxPeriodRefusal("resting", form.resting) === null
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

export function providerForSystem(
  catalogue: SandboxCatalogue,
  opening: StageShape,
  os: SandboxOs,
): SandboxCatalogueProvider | null {
  return (
    (os === opening.os ? stageProviderForShape(catalogue, opening) : null) ??
    stageProviderFor(catalogue, os)
  );
}

/**
 * The shape with its disk named. A null disk is the catalogue's default, which
 * a refresh can change while the sheet is open.
 */
export function withNamedDisk(
  shape: StageShape,
  provider: SandboxCatalogueProvider,
): StageShape {
  const quoted = stageQuotedSize(provider, shape);
  return quoted === null ? shape : { ...shape, diskMb: quoted.shape.diskMb };
}

/** Every system a creatable provider offers, in catalogue order. */
export function offeredSystems(
  catalogue: SandboxCatalogue,
): readonly SandboxOs[] {
  const offered = catalogue.providers.filter(
    ({ creatable, regions }) => creatable && regions.length > 0,
  );
  return [...new Set(offered.flatMap(({ os }) => os))];
}

/** `Grows to 16 vCPU · 64 GB`; null for a size that stays as it starts. */
export function growthLine(rung: SandboxShapeRung): string | null {
  const growth = sandboxGrowthLabel(
    rung.cpus,
    rung.memoryMb,
    rung.grows ?? null,
  );
  return growth === null ? null : sentenceCase(growth);
}

/** What a listed size grows to, or the disk a fixed one comes with. */
export function sizeDetail(
  catalogue: SandboxCatalogue,
  size: StageSize,
): string | null {
  const provider = stageProviderForShape(catalogue, size);
  if (provider === null || provider.shapes === null) return null;
  const quoted = stageQuotedSize(provider, size);
  if (quoted === null) return null;
  if (quoted.grows === null) return `${formatMemory(quoted.shape.diskMb)} disk`;
  const growth = sandboxGrowthLabel(size.cpus, size.memoryMb, quoted.grows);
  return growth === null ? null : sentenceCase(growth);
}
