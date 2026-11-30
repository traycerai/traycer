import type {
  BodyTarget,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { appLogger } from "@/lib/logger";
import type { BodyProgressResult } from "../../artifact-body-convergence";
import type {
  OpenEpicBodyCarryPlacement,
  OpenEpicStoreHandle,
} from "../../store";
import {
  isUncoveredBodyCarry,
  markBodyCarryCovered,
} from "./body-carry-coverage";
import {
  authoredBodyCarry,
  type RendererBodyCutRef,
} from "./renderer-body-cut";

type CaptureSource = Pick<OpenEpicStoreHandle, "pinBodyCarry">;
type SourceBindings = Map<WriteBinding, RendererBodyCutRef[]>;

interface CaptureBodyProgress<Origin extends CaptureSource> {
  readonly artifactId: string;
  readonly binding: WriteBinding;
  readonly target: BodyTarget;
  readonly cuts: readonly RendererBodyCutRef[];
  readonly signal: AbortSignal;
  readonly onCovered: (cuts: readonly RendererBodyCutRef[]) => void;
  readonly getOrigin: (cut: RendererBodyCutRef) => Origin | undefined;
  readonly retainedSources: readonly Origin[];
  readonly retireCoveredSource: (source: Origin) => void;
}

export interface ProgressCapture {
  readonly kind: "captured";
  readonly placements: readonly OpenEpicBodyCarryPlacement[];
  readonly isCurrent: () => boolean;
  readonly covered: () => void;
}

type CaptureResult = BodyProgressResult | ProgressCapture;

function selectCarrySources<Origin extends CaptureSource>({
  artifactId,
  binding,
  target,
  cuts,
  getOrigin,
  retainedSources,
}: CaptureBodyProgress<Origin>):
  | BodyProgressResult
  | { kind: "sources"; sources: Map<Origin, SourceBindings> } {
  const sources = new Map<Origin, SourceBindings>();
  for (const origin of retainedSources) {
    sources.set(origin, new Map());
  }
  for (const cut of cuts) {
    if (cut.artifactId !== artifactId || cut.state() === "retired") continue;
    const origin = getOrigin(cut);
    if (origin === undefined) return { kind: "blocked" };
    const state = cut.state();
    // Owed is visible before the ordinary dispatch posts. An exact pending
    // submit or replay owns this attempt until its admission producer settles.
    if (state === "pending") return { kind: "wait", for: "capture" };
    if (
      state === "worker-owned" &&
      cut.binding === binding &&
      cut.workerAttachment() === target.attachment
    ) {
      continue;
    }
    const byBinding =
      sources.get(origin) ?? new Map<WriteBinding, RendererBodyCutRef[]>();
    const selected = byBinding.get(cut.binding) ?? [];
    selected.push(cut);
    byBinding.set(cut.binding, selected);
    sources.set(origin, byBinding);
  }
  return { kind: "sources", sources };
}

export async function captureBodyProgress<Origin extends CaptureSource>(
  input: CaptureBodyProgress<Origin>,
): Promise<CaptureResult> {
  const {
    artifactId,
    signal,
    onCovered,
    retainedSources,
    retireCoveredSource,
  } = input;
  const selectedSources = selectCarrySources(input);
  if (selectedSources.kind !== "sources") return selectedSources;

  const placements: OpenEpicBodyCarryPlacement[] = [];
  const pins: (() => boolean)[] = [];
  const coveredRefs = new Set<RendererBodyCutRef>();
  const coveredSources = new Set<Origin>();
  const isAborted = () => signal.aborted;

  async function captureGroup(
    origin: Origin,
    selected: readonly RendererBodyCutRef[] | undefined,
  ): Promise<BodyProgressResult | null> {
    if (isAborted()) return { kind: "wait", for: "proof" };
    const pin = origin.pinBodyCarry?.(signal, { artifactId, cuts: selected });
    if (pin === undefined) return { kind: "blocked" };
    const manifest = await pin.manifest;
    if (isAborted()) return { kind: "wait", for: "proof" };
    if (manifest.blocked !== undefined) return { kind: "blocked" };
    if (manifest.bodyComplete !== true || !pin.isCurrent()) {
      return { kind: "wait", for: "capture" };
    }
    pins.push(pin.isCurrent);
    for (const [position, capture] of manifest.bodies.entries()) {
      const attributed = capture.rendererCuts?.filter((cut) =>
        selected?.includes(cut),
      );
      if (!isUncoveredBodyCarry(origin, pin.binding, capture)) {
        for (const cut of attributed ?? []) coveredRefs.add(cut);
        continue;
      }
      placements.push({
        artifactId,
        source: capture.source,
        authored: authoredBodyCarry(capture, origin, pin, position),
        covered: () => {
          if (!pin.isBindingCurrent()) return;
          markBodyCarryCovered(origin, pin.binding, capture);
          coveredSources.add(origin);
          for (const cut of attributed ?? []) coveredRefs.add(cut);
        },
      });
    }
    return null;
  }

  for (const [origin, byBinding] of selectedSources.sources) {
    const groups = byBinding.size === 0 ? [undefined] : byBinding.values();
    for (const selected of groups) {
      const wait = await captureGroup(origin, selected);
      if (wait !== null) return wait;
    }
  }

  const isCurrent = () => pins.every((read) => read());
  const covered = () => {
    for (const source of retainedSources) {
      if (!coveredSources.delete(source)) continue;
      const pin = source.pinBodyCarry?.(signal, undefined);
      void pin?.manifest
        .then((manifest) => {
          if (
            !signal.aborted &&
            manifest.complete &&
            pin.isCurrent() &&
            !manifest.bodies.some((item) =>
              isUncoveredBodyCarry(source, pin.binding, item),
            )
          ) {
            retireCoveredSource(source);
          }
        })
        .catch((cause: unknown) => {
          appLogger.error(
            "[open-epic] could not retire the covered body",
            { artifactId },
            cause,
          );
        });
    }
    if (coveredRefs.size > 0) onCovered([...coveredRefs]);
  };
  return { kind: "captured", placements, isCurrent, covered };
}
