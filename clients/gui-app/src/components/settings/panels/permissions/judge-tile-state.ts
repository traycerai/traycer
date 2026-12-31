/**
 * Docs: see ../../SETTINGS.md (Permissions ▸ Judge).
 * Update that file whenever this settings surface changes.
 *
 * Keep pure tile decisions testable outside the component module so Fast
 * Refresh can reload the component.
 */
import {
  guiHarnessIdSchema,
  type GuiHarnessOption,
} from "@traycer/protocol/host/index";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type {
  AutoJudgeEffective,
  AutoJudgeGetResponse,
  AutoJudgeSelection,
} from "@traycer/protocol/host/auto-mode/contracts";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { HarnessModelSelection } from "@/components/home/data/landing-options";
import {
  profileDropdownShown,
  resolvedProfileRow,
  type RemovedProviderProfile,
} from "@/components/providers/provider-profile-model";
import {
  harnessCanJudge,
  judgeProviderBlocker,
  judgeWarningCause,
  offeredJudgeProfileIds,
  providerForHarness,
  type JudgeWarningCause,
} from "@/components/settings/panels/auto-judge-selection";
import {
  providerIdToGuiHarnessId,
  sortGuiHarnessesByProviderOrder,
} from "@/lib/provider-ordering";

// Only settlement of the latest draft ID can clear the displayed pick.
// A null selection switches to Automatic.
export interface JudgeDraft {
  readonly id: number;
  readonly selection: AutoJudgeSelection | null;
  // Automatic remembers the visible pick, even one still saving.
  readonly clearing: AutoJudgeSelection | null;
}

/**
 * The rows of the tile-state table.
 *
 * - `loading`: the record, the harness list or the providers list has not
 *   answered. Both tiles are inert, no face.
 * - `picked`: a model is chosen (stored, or the latest pick on screen).
 * - `last-runs`: Automatic, and the last pick can run here. The second tile
 *   shows it dimmed and inert; choosing the tile brings it back.
 * - `last-broken`: Automatic, and the last pick cannot run here. The face
 *   names why; choosing the tile opens the picker instead of saving it.
 * - `no-last`: Automatic, and the machine has no last pick (or its host is too
 *   old to keep one). The face says "Choose a model"; choosing the tile opens
 *   the picker.
 */
export type JudgeTileRow =
  | "loading"
  | "picked"
  | "last-runs"
  | "last-broken"
  | "no-last";

export interface JudgeTileState {
  readonly row: JudgeTileRow;
  /** The host cannot store a selection: every face is inert, at full opacity. */
  readonly readOnly: boolean;
  // Current or last pick on the second tile, if any.
  readonly shown: AutoJudgeSelection | null;
  /** Why the last pick cannot run, in `last-broken`; `null` otherwise. */
  readonly lastCause: JudgeWarningCause | null;
}

// During a switch to Automatic both cached selections may lag a pending
// pick. Use what the draft cleared to avoid flashing an older choice.
// Hosts before autoJudge.get@1.2 omit lastSelection.
export function lastJudgePick(
  record: AutoJudgeGetResponse,
  draft: JudgeDraft | null,
): AutoJudgeSelection | null {
  if (draft !== null && draft.selection === null && draft.clearing !== null) {
    return draft.clearing;
  }
  return record.lastSelection ?? null;
}

export function displayedJudgePick(
  record: AutoJudgeGetResponse | undefined,
  draft: JudgeDraft | null,
): AutoJudgeSelection | null {
  if (draft !== null) return draft.selection;
  return record?.selection ?? null;
}

// Choose which catalog to load before judging the last pick.
export function shownJudgePick(
  record: AutoJudgeGetResponse | undefined,
  draft: JudgeDraft | null,
): AutoJudgeSelection | null {
  if (record === undefined) return null;
  return displayedJudgePick(record, draft) ?? lastJudgePick(record, draft);
}

// Wait for the record and for both provider and harness lists to return
// data or an error before allowing a last pick to be saved. The host's blocked
// verdict applies to the stored selection only. Old hosts may omit canJudge,
// and model availability remains uncertain until the separate model read
// finishes. The card does not wait for that read.
export function judgeTileState(input: {
  readonly record: AutoJudgeGetResponse | undefined;
  readonly draft: JudgeDraft | null;
  readonly canWrite: boolean;
  /** The harness and providers lists have both answered, with data or an error. */
  readonly catalogsAnswered: boolean;
  readonly harnesses: ReadonlyArray<GuiHarnessOption> | undefined;
  readonly providers: ReadonlyArray<ProviderCliState> | undefined;
  /** The shown pick's catalog (`shownJudgePick`), `undefined` until it answers. */
  readonly shownModels: ReadonlyArray<GuiAgentModelOption> | undefined;
}): JudgeTileState {
  const { record, draft } = input;
  const readOnly = !input.canWrite;
  if (record === undefined || !input.catalogsAnswered) {
    return { row: "loading", readOnly, shown: null, lastCause: null };
  }
  const displayed = displayedJudgePick(record, draft);
  if (displayed !== null) {
    return { row: "picked", readOnly, shown: displayed, lastCause: null };
  }
  const last = lastJudgePick(record, draft);
  if (last === null) {
    return { row: "no-last", readOnly, shown: null, lastCause: null };
  }
  const cause = judgeWarningCause({
    stored: last,
    blocked: null,
    harnesses: input.harnesses,
    offeredModels: input.shownModels,
    offeredProfileIds: offeredJudgeProfileIds(input.providers, last.harnessId),
  });
  return {
    row: cause === null ? "last-runs" : "last-broken",
    readOnly,
    shown: last,
    lastCause: cause,
  };
}

// A runnable last pick restores directly. Keep the picker enabled where
// it can open because disabling it forces it closed.
export function judgePickerDisabled(state: JudgeTileState): boolean {
  return state.row === "loading" || state.readOnly || state.row === "last-runs";
}

/**
 * The face is inert - `aria-disabled`, out of the Tab order and transparent to
 * the pointer, so a click on it lands on the tile - exactly where the picker
 * cannot open. Never natively `disabled`: a disabled button eats the click.
 */
export function judgeFaceInert(state: JudgeTileState): boolean {
  return judgePickerDisabled(state);
}

export function judgeFaceDimmed(state: JudgeTileState): boolean {
  if (state.readOnly) return false;
  return (
    state.row === "last-runs" ||
    state.row === "last-broken" ||
    state.row === "no-last"
  );
}

export function judgeTileOpensPicker(state: JudgeTileState): boolean {
  if (state.readOnly) return false;
  return state.row === "last-broken" || state.row === "no-last";
}

// An unknown harness uses an unpicked seed. Marking that seed would
// identify an unrelated model as the judge.
export function judgeSelectionMarked(state: JudgeTileState): boolean {
  return (
    state.row === "picked" &&
    state.shown !== null &&
    judgeStoreSelection(state.shown) !== null
  );
}

const TRAYCER_HARNESS_ID = providerIdToGuiHarnessId("traycer");

/** A stored selection in the toolbar store's vocabulary, or `null` for a
 *  harness id this build does not know. */
export function judgeStoreSelection(
  selection: AutoJudgeSelection,
): HarnessModelSelection | null {
  const parsed = guiHarnessIdSchema.safeParse(selection.harnessId);
  if (!parsed.success) return null;
  return {
    harnessId: parsed.data,
    modelSlug: selection.model,
    profileId: selection.profileId,
  };
}

// Seed from a recognized Automatic default or the first runnable provider,
// falling back to Traycer. An empty slug resolves to the catalog default.
// This only positions the picker until the user chooses.
export function judgeUnpickedSeed(
  effective: AutoJudgeEffective | null | undefined,
  harnesses: ReadonlyArray<GuiHarnessOption> | undefined,
): HarnessModelSelection {
  if (effective !== null && effective !== undefined) {
    if (effective.source === "default") {
      const parsed = guiHarnessIdSchema.safeParse(effective.harnessId);
      if (parsed.success) {
        return {
          harnessId: parsed.data,
          modelSlug: effective.model,
          profileId: null,
        };
      }
    }
  }
  const runnable =
    harnesses === undefined
      ? undefined
      : sortGuiHarnessesByProviderOrder(harnesses).find(
          (row) =>
            harnessCanJudge(row) &&
            row.available &&
            judgeProviderBlocker(row) === null,
        );
  return {
    harnessId: runnable?.id ?? TRAYCER_HARNESS_ID,
    modelSlug: "",
    profileId: null,
  };
}

export function judgeSeedSelection(input: {
  readonly state: JudgeTileState;
  readonly effective: AutoJudgeEffective | null | undefined;
  readonly harnesses: ReadonlyArray<GuiHarnessOption> | undefined;
}): HarnessModelSelection {
  const { shown } = input.state;
  const fromShown = shown === null ? null : judgeStoreSelection(shown);
  return fromShown ?? judgeUnpickedSeed(input.effective, input.harnesses);
}

// Follow the composer button. Show an existing account from one profile
// for providers that support profiles, otherwise from two.
export function judgeFaceAccount(
  providers: ReadonlyArray<ProviderCliState> | undefined,
  selection: AutoJudgeSelection,
): ProviderProfile | null {
  const provider = providerForHarness(providers, selection.harnessId);
  if (provider === undefined) return null;
  // A removed pin resolves to no row either way, so the removed list cannot change this.
  if (
    !profileDropdownShown(
      provider.providerId,
      provider.profiles,
      NO_REMOVED_PROFILES,
      selection.profileId,
    )
  ) {
    return null;
  }
  return resolvedProfileRow(
    provider.profiles,
    NO_REMOVED_PROFILES,
    selection.profileId,
  );
}

const NO_REMOVED_PROFILES: readonly RemovedProviderProfile[] = [];

// Name the billed account only among multiple profiles. Leave missing
// accounts to judgeWarningCause.
export function judgeBilledAccount(
  providers: ReadonlyArray<ProviderCliState> | undefined,
  selection: AutoJudgeSelection,
): ProviderProfile | null {
  const profiles = providerForHarness(providers, selection.harnessId)?.profiles;
  if (profiles === undefined || profiles.length < 2) return null;
  return resolvedProfileRow(profiles, NO_REMOVED_PROFILES, selection.profileId);
}

// Explain a broken last pick on the dimmed face before it is clicked.
export function judgeCauseShortLabel(cause: JudgeWarningCause): string {
  switch (cause.kind) {
    case "provider":
      return cause.blocker;
    case "provider-disabled":
      return "Turned off";
    case "unsupported-harness":
      return "Can't judge here";
    case "unrecognized":
      return "Unknown provider";
    case "model":
      return "No longer offered";
    case "profile":
      return "Account removed";
  }
}
