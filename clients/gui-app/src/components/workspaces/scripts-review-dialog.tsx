import { useDiscardChanges } from "@/components/ui/use-discard-changes";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check } from "lucide-react";
import type { WorktreeEntryScripts } from "@traycer/protocol/host/worktree-schemas";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { RepoScriptsFields } from "@/components/workspaces/repo-scripts-fields";
import {
  repoScriptsRequestPayload,
  repoScriptsValueFromScripts,
  type OsForm,
  type RepoScriptsSeed,
  type RepoScriptsValue,
} from "@/components/workspaces/repo-scripts-form";

// Existing checkouts keep their original comparison once editing starts.
// A branch preview has no checked write, so it must fill each untouched box.
type FollowSeed = boolean | "branch";

type ScriptReviewSaveState = "idle" | "saving" | "saved";

const SCRIPT_REVIEW_SAVED_CLOSE_MS = 650;

/**
 * Shared setup and teardown editor. Callers own persistence through onSave
 * and unmount on onOpenChange(false). The dialog stays open while mounted.
 */
export function ScriptsReviewDialog(props: {
  readonly title: string;
  readonly description: string;
  /** Omit label and value together if the branch preview repeats the name. */
  readonly path: { readonly label: string; readonly value: string } | null;
  readonly scriptSeed: RepoScriptsSeed | null;
  // Hide fields until the first seed without interrupting Branch naming.
  readonly seedPending: boolean;
  // An untouched form shows a newer seed. False while the seed is a stand-in:
  // it must not replace or empty what the form shows.
  readonly followSeed: FollowSeed;
  // While the seed is unavailable an error replaces the spinner. A resolved
  // seed can instead carry a warning above the editable fields.
  readonly errorNote: string | null;
  // Pass null when the scripts section needs no caption of its own.
  readonly scriptsNote: string | null;
  readonly inUseNote: string | null;
  // Branch naming follows scripts when present. Only then does the scripts
  // section need its own heading.
  readonly repositoryDefaultsSlot: ReactNode | null;
  readonly testId: string;
  // Footer action label (idle state only - a successful save always shows
  // "Saved" regardless). Callers name what they're persisting - both current
  // callers use "Save".
  readonly saveLabel: string;
  // Returns a promise that resolves when the save actually succeeded and rejects
  // when it failed, so the dialog only shows "Saved"/closes on real success
  // (a synchronous caller returns an already-resolved promise).
  // `openedWith` is what the form showed before the person typed.
  readonly onSave: (
    scripts: WorktreeEntryScripts,
    openedWith: WorktreeEntryScripts,
  ) => Promise<unknown>;
  // Radix's `DialogContent` calls this on Escape BEFORE it dismisses the
  // dialog; call `event.preventDefault()` to keep the dialog open (e.g. a
  // nested editor inside `repositoryDefaultsSlot` wants to consume Escape as
  // its own "cancel" instead). A no-op (`() => {}`) preserves plain
  // Escape-closes-the-dialog behavior.
  readonly onEscapeKeyDown: (event: KeyboardEvent) => void;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const { waiting, openedWith, scripts, setScripts, typed } = useScriptsForm(
    props.scriptSeed,
    props.seedPending,
    props.followSeed,
  );
  const seedFailed = waiting && props.errorNote !== null;
  const { saveState, saveBusy, canSave, handleSave, handleOpenChange } =
    useScriptsReviewSave({
      scripts,
      openedWith,
      typed,
      onSave: props.onSave,
      onOpenChange: props.onOpenChange,
    });

  const { ask, question, onFocusCapture } = useDiscardChanges();
  const close = () =>
    canSave ? ask(() => handleOpenChange(false)) : handleOpenChange(false);
  return (
    <Dialog open onOpenChange={close}>
      {question}
      <DialogContent
        onFocusCapture={onFocusCapture}
        layout="banded"
        className="flex max-h-[calc(var(--spacing-safe-svh)-var(--safe-area-inset-bottom)-2rem)] w-full flex-col overflow-hidden sm:max-w-[min(52rem,var(--safe-area-width),calc(100%-2rem))]"
        data-testid={props.testId}
        showCloseButton={!saveBusy}
        onEscapeKeyDown={props.onEscapeKeyDown}
      >
        <DialogHeader className="shrink-0 gap-1.5">
          <DialogTitle size="lg">{props.title}</DialogTitle>
          <DialogDescription>{props.description}</DialogDescription>
        </DialogHeader>
        <fieldset
          disabled={saveBusy}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain border-0 p-0 px-6"
        >
          <div className="flex flex-col gap-3 py-4">
            {props.repositoryDefaultsSlot !== null ? (
              <h3 className="text-ui-sm font-semibold text-foreground">
                Setup &amp; teardown scripts
              </h3>
            ) : null}
            <ScriptsPathRow path={props.path} />
            {props.scriptsNote !== null ? (
              <p className="text-ui-xs text-muted-foreground">
                {props.scriptsNote}
              </p>
            ) : null}
            <ScriptsErrorNote note={props.errorNote} testId={props.testId} />
            {waiting && !seedFailed ? (
              <div
                className="flex min-h-[8rem] items-center justify-center gap-2 text-muted-foreground"
                data-testid={`${props.testId}-seed-loading`}
                role="status"
                aria-live="polite"
              >
                <AgentSpinningDots
                  className={undefined}
                  testId={`${props.testId}-seed-spinner`}
                  variant={undefined}
                />
                <span>Loading scripts…</span>
              </div>
            ) : null}
            {waiting ? null : (
              <RepoScriptsFields value={scripts} onChange={setScripts} />
            )}
            {props.inUseNote !== null ? (
              <p className="text-ui-xs text-muted-foreground">
                {props.inUseNote}
              </p>
            ) : null}
          </div>
          {props.repositoryDefaultsSlot !== null ? (
            <div className="flex flex-col gap-4 border-t border-foreground/10 py-4">
              {props.repositoryDefaultsSlot}
            </div>
          ) : null}
        </fieldset>
        <DialogFooter className="shrink-0 flex-row justify-end">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saveBusy}
            onClick={close}
          >
            Close
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            hidden={seedFailed}
            disabled={
              !canSave || (props.followSeed === "branch" && props.seedPending)
            }
            aria-live="polite"
            onClick={handleSave}
          >
            {saveState === "saving" ? (
              <AgentSpinningDots
                className={undefined}
                testId={`${props.testId}-save-spinner`}
                variant={undefined}
              />
            ) : null}
            {saveState === "saved" ? <Check className="size-4" /> : null}
            <span>{saveState === "saved" ? "Saved" : props.saveLabel}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Keep edits when a read finishes. For Local and existing worktrees, also
 * keep the original values for the host to compare at Save.
 */
function useScriptsForm(
  scriptSeed: RepoScriptsSeed | null,
  seedPending: boolean,
  followSeed: FollowSeed,
) {
  const seed = repoScriptsValueFromScripts(scriptSeed);
  const [waiting, setWaiting] = useState(seedPending);
  const [shown, setShown] = useState(seed);
  const [scripts, setScripts] = useState(seed);
  const openedWith = repoScriptsRequestPayload(shown);
  const typed = !worktreeScriptsEqual(
    repoScriptsRequestPayload(scripts),
    openedWith,
  );
  const newer =
    followSeed &&
    !seedPending &&
    (!typed || followSeed === "branch") &&
    !worktreeScriptsEqual(repoScriptsRequestPayload(seed), openedWith);
  // Loading the scripts must not remount Branch naming.
  if (waiting ? !seedPending : newer) {
    setShown(seed);
    setScripts(
      typed
        ? {
            setup: keepEdits(scripts.setup, shown.setup, seed.setup),
            teardown: keepEdits(
              scripts.teardown,
              shown.teardown,
              seed.teardown,
            ),
          }
        : seed,
    );
    setWaiting(false);
  }
  return { waiting, openedWith, scripts, setScripts, typed };
}

function keepEdits(draft: OsForm, shown: OsForm, branch: OsForm): OsForm {
  const value = (key: keyof OsForm) =>
    draft[key] === shown[key] ? branch[key] : draft[key];
  return {
    default: value("default"),
    macos: value("macos"),
    windows: value("windows"),
    linux: value("linux"),
  };
}

/** Holds the edit lock until all writes settle, then closes after confirmation. */
function useScriptsReviewSave(props: {
  readonly scripts: RepoScriptsValue;
  readonly openedWith: WorktreeEntryScripts;
  readonly typed: boolean;
  readonly onSave: (
    scripts: WorktreeEntryScripts,
    openedWith: WorktreeEntryScripts,
  ) => Promise<unknown>;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { scripts } = props;
  const [saveState, setSaveState] = useState<ScriptReviewSaveState>("idle");
  const closeTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const clearSaveTimers = useCallback((): void => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearSaveTimers();
    };
  }, [clearSaveTimers]);

  const saveBusy = saveState !== "idle";
  const canSave = !saveBusy && props.typed;

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen && saveBusy) return;
    props.onOpenChange(nextOpen);
  };

  const handleSave = (): void => {
    if (!canSave) return;
    const payload = repoScriptsRequestPayload(scripts);
    clearSaveTimers();
    setSaveState("saving");
    // Drive the confirmation off the real save outcome: "Saved" + auto-close on
    // success only; a failed save (the caller surfaces its own error toast)
    // returns to idle so the user can retry instead of seeing a false success.
    void props.onSave(payload, props.openedWith).then(
      () => {
        if (!mountedRef.current) return;
        setSaveState("saved");
        closeTimerRef.current = window.setTimeout(() => {
          props.onOpenChange(false);
        }, SCRIPT_REVIEW_SAVED_CLOSE_MS);
      },
      () => {
        if (mountedRef.current) setSaveState("idle");
      },
    );
  };

  return { saveState, saveBusy, canSave, handleSave, handleOpenChange };
}

function ScriptsPathRow(props: {
  readonly path: { readonly label: string; readonly value: string } | null;
}): ReactNode {
  if (props.path === null) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-ui-xs font-medium text-muted-foreground">
        {props.path.label}
      </span>
      <code className="rounded-md bg-foreground/5 px-2.5 py-2 font-mono text-code-xs text-foreground wrap-anywhere select-all">
        {props.path.value}
      </code>
    </div>
  );
}

function ScriptsErrorNote(props: {
  readonly note: string | null;
  readonly testId: string;
}): ReactNode {
  if (props.note === null) return null;
  return (
    <div
      className="my-1 flex items-center justify-between gap-3 rounded-md border border-destructive/30 px-3 py-2 text-ui-sm text-destructive"
      role="alert"
      data-testid={`${props.testId}-error-note`}
    >
      <span>{props.note}</span>
      <ReportIssueAction
        context={createReportIssueContext({
          title: "Could not load folder scripts",
          message: null,
          code: null,
          source: "Folder scripts",
        })}
        presentation="link"
        className="shrink-0"
      />
    </div>
  );
}

function worktreeScriptsEqual(
  left: WorktreeEntryScripts,
  right: WorktreeEntryScripts,
): boolean {
  return (
    osScriptsEqual(left.setup, right.setup) &&
    osScriptsEqual(left.teardown, right.teardown)
  );
}

function osScriptsEqual(
  left: WorktreeEntryScripts["setup"],
  right: WorktreeEntryScripts["setup"],
): boolean {
  return (
    left.default === right.default &&
    left.macos === right.macos &&
    left.windows === right.windows &&
    left.linux === right.linux
  );
}
