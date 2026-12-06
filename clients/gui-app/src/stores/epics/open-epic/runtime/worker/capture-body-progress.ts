import type { OwedBodyWork } from "./owed-body-work";
import type {
  BodyTarget,
  CutUse,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BodyProgressResult } from "../../artifact-body-convergence";
import type {
  OpenEpicBodyCarryPlacement,
  OpenEpicStoreHandle,
} from "../../store";
import {
  isUncoveredBodyCarry,
  markBodyCarryCovered,
} from "./body-carry-coverage";
import { authoredBodyCut, type RendererBodyCutRef } from "./renderer-body-cut";
import type { AcknowledgedBodyCarry } from "./named-body-obligations";

type CaptureSource = Pick<OpenEpicStoreHandle, "pinBodyCarry">;
type SourceBindings = Map<WriteBinding, RendererBodyCutRef[]>;

interface CaptureBodyProgress<Origin extends CaptureSource> {
  readonly readAcknowledged?: (
    origin: Origin,
  ) => readonly AcknowledgedBodyCarry[] | undefined;
  readonly work: OwedBodyWork;
  readonly artifactId: string;
  readonly binding: WriteBinding;
  readonly target: BodyTarget;
  readonly cuts: readonly RendererBodyCutRef[];
  readonly signal: AbortSignal;
  readonly onCovered: (cuts: readonly RendererBodyCutRef[]) => void;
  readonly getOrigin: (cut: RendererBodyCutRef) => Origin | undefined;
  readonly retainedSources: readonly Origin[];
  readonly heldSource?: Origin;
  readonly retireCoveredSource: (source: Origin) => void;
  /**
   * Pin a source that owes no cut at an empty set of cuts, so its pin does
   * not wait for registered writers to leave. For a capture read with the
   * writer still open, to decide a hand-off rather than to retire a source:
   * a later keystroke or acknowledgement still makes the pin stale
   * (`isCurrent`). Omitted, a source that owes nothing is pinned whole and
   * waits for its writers, as a retirement needs.
   */
  readonly writerOpen?: true;
}

export interface ProgressCapture {
  readonly kind: "captured";
  readonly placements: readonly OpenEpicBodyCarryPlacement[];
  readonly prefixCuts: readonly RendererBodyCutRef[];
  readonly priorCuts: readonly RendererBodyCutRef[];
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
  heldSource,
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
    // A held renderer has its authored cut before dispatch completes. Other
    // sources wait until their pending submit or replay resolves ownership.
    if (state === "pending" && origin !== heldSource)
      return { kind: "wait", for: "capture" };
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
    work,
  } = input;
  const selectedSources = selectCarrySources(input);
  if (selectedSources.kind !== "sources") return selectedSources;

  const placements: OpenEpicBodyCarryPlacement[] = [];
  const pins: (() => boolean)[] = [];
  const coveredRefs = new Set<RendererBodyCutRef>();
  const settleSources: (() => void)[] = [];
  const prefixCuts = new Set<RendererBodyCutRef>();
  const priorCuts = new Set<RendererBodyCutRef>();
  const isAborted = () => signal.aborted;

  // eslint-disable-next-line complexity -- Validate ownership and attribute each captured cut.
  async function captureGroup(
    origin: Origin,
    selected: readonly RendererBodyCutRef[] | undefined,
  ): Promise<BodyProgressResult | null> {
    if (isAborted()) return { kind: "wait", for: "proof" };
    const acknowledged = input.readAcknowledged?.(origin);
    const pin = origin.pinBodyCarry?.(signal, {
      artifactId,
      cuts: selected,
      ...(acknowledged === undefined ? {} : { acknowledged }),
      ...(input.heldSource === origin ? { heldPrefix: true as const } : {}),
    });
    if (pin === undefined) return { kind: "blocked" };
    const manifest = await pin.manifest;
    if (isAborted()) return { kind: "wait", for: "proof" };
    if (manifest.bodyComplete !== true || !pin.isCurrent()) {
      return { kind: "wait", for: "capture" };
    }
    pins.push(pin.isCurrent);
    const workerCuts: CutUse[] = [];
    const rendererSequences = new Set<number>();
    settleSources.push(() => {
      if (rendererSequences.size || workerCuts.length)
        pin.settleOwners?.({
          artifactId,
          binding: pin.binding,
          workerCuts,
          rendererSequences: [...rendererSequences],
        });
    });
    for (const capture of manifest.bodies) {
      const attributed = capture.rendererCuts?.filter((cut) =>
        input.heldSource === origin
          ? input.getOrigin(cut) === origin
          : selected?.includes(cut) === true,
      );
      if (
        input.heldSource === origin &&
        attributed?.length !== capture.rendererCuts?.length
      )
        return { kind: "wait", for: "capture" };
      for (const cut of attributed ?? []) {
        if (
          input.heldSource === origin &&
          pin.heldAttachment !== undefined &&
          cut.attachment !== pin.heldAttachment
        )
          priorCuts.add(cut);
        else prefixCuts.add(cut);
      }
      const creditOwner = () => {
        if (
          capture.cutId !== undefined &&
          capture.acknowledged !== true &&
          (capture.rendererCuts === undefined ||
            capture.rendererCuts.some((cut) => cut.archived === true))
        ) {
          workerCuts.push({
            cutId: capture.cutId,
            throughLocalSequence: capture.source.includedLocalSequence,
          });
        }
        if (
          capture.acknowledged === true &&
          manifest.admittedCuts?.some(
            (group) =>
              group.artifactId === artifactId &&
              group.binding === pin.binding &&
              group.sequences.includes(capture.source.includedLocalSequence),
          )
        ) {
          rendererSequences.add(capture.source.includedLocalSequence);
        }
        for (const cut of attributed ?? []) {
          coveredRefs.add(cut);
          if (cut.binding === pin.binding && cut.archived !== true)
            rendererSequences.add(cut.sequence);
        }
      };
      if (!isUncoveredBodyCarry(work, pin.binding, capture)) {
        creditOwner();
        continue;
      }
      placements.push({
        work,
        sourceBinding: pin.binding,
        artifactId,
        origin,
        source: capture.source,
        ...(attributed === undefined ? {} : { rendererCuts: attributed }),
        authored: authoredBodyCut(capture, pin.binding),
        ...(capture.acknowledged === true && capture.cutId !== undefined
          ? { acknowledged: { origin, cutId: capture.cutId } }
          : {}),
        covered: () => {
          if (!pin.isBindingCurrent()) return;
          markBodyCarryCovered(work, pin.binding, capture);
          creditOwner();
        },
      });
    }
    return null;
  }

  for (const [origin, byBinding] of selectedSources.sources) {
    const whole = input.writerOpen === true ? [] : undefined;
    const groups = byBinding.size === 0 ? [whole] : byBinding.values();
    for (const selected of groups) {
      const wait = await captureGroup(origin, selected);
      if (wait !== null) return wait;
    }
  }

  const isCurrent = () => pins.every((read) => read());
  const covered = () => {
    for (const settle of settleSources) settle();
    for (const source of retainedSources) retireCoveredSource(source);
    if (coveredRefs.size > 0) onCovered([...coveredRefs]);
  };
  return {
    kind: "captured",
    placements,
    prefixCuts: [...prefixCuts],
    priorCuts: [...priorCuts],
    isCurrent,
    covered,
  };
}
