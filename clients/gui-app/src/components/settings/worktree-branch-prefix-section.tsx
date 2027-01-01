import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, RotateCcw } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  DEFAULT_WORKTREE_BRANCH_PREFIX,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { worktreeBranchPrefixError } from "@/lib/worktree/worktree-branch-prefix-validation";
import { pickFriendlyBranchSuffix } from "@/lib/worktree/random-friendly-name";

const RESET_TOOLTIP = `Reset to "${DEFAULT_WORKTREE_BRANCH_PREFIX}"`;
// Mirrors the agent-selection-guide editor's debounce-autosave convention
// (`agent-selection-guide-section.tsx`), scaled down for a plain-text field.
const SAVE_DEBOUNCE_MS = 500;
// Mirrors SegmentCopyButton's COPIED_RESET_MS - long enough to register as
// deliberate feedback, short enough to get out of the way.
const SAVED_FLASH_MS = 1600;

export function WorktreeBranchPrefixSection(): ReactNode {
  const saved = useSettingsStore((s) => s.worktreeBranchPrefix);
  const setWorktreeBranchPrefix = useSettingsStore(
    (s) => s.setWorktreeBranchPrefix,
  );
  // Keep edits local so autosave cannot move the caret. When idle, adopt
  // external writes and the trimmed value of a commit.
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  // Track pending edits explicitly because whitespace can leave the raw draft
  // different from the saved value even after a commit.
  const [hasLocalEdit, setHasLocalEdit] = useState(false);
  // Flash only for local saves and resets.
  const [justSaved, setJustSaved] = useState(false);
  // Use state for render-time comparison. Keep the flash across trim
  // normalization and clear it on adoption of a different value.
  const [lastFlashedValue, setLastFlashedValue] = useState<string | null>(null);
  const draftRef = useRef(draft);
  // Mirror writes immediately so the scheduled debounce sees current edit
  // state despite capturing an earlier render.
  const hasLocalEditRef = useRef(false);
  const debounceRef = useRef<number | null>(null);
  const savedFlashRef = useRef<number | null>(null);
  // Keep the example suffix stable while typing.
  const [previewSuffix] = useState(() => pickFriendlyBranchSuffix());
  const errorId = useId();
  // Reset unmounts its button, so return focus to the input.
  const prefixInputRef = useRef<HTMLInputElement>(null);

  // Adopt during render to avoid briefly showing stale text.
  if (!hasLocalEdit && saved !== draft) {
    setDraft(saved);
    setError(null);
    if (justSaved && saved !== lastFlashedValue) {
      setJustSaved(false);
    }
  }

  // Sync outside render so timers and cleanup see the latest draft.
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    return () => {
      if (savedFlashRef.current !== null) {
        window.clearTimeout(savedFlashRef.current);
      }
      if (debounceRef.current === null) return;
      window.clearTimeout(debounceRef.current);
      // Unmount may skip blur. Save valid pending edits directly without
      // updating local state.
      const trimmed = draftRef.current.trim();
      if (worktreeBranchPrefixError(trimmed) !== null) return;
      if (trimmed !== useSettingsStore.getState().worktreeBranchPrefix) {
        setWorktreeBranchPrefix(trimmed);
      }
    };
  }, [setWorktreeBranchPrefix]);

  const clearPendingDebounce = (): void => {
    if (debounceRef.current === null) return;
    window.clearTimeout(debounceRef.current);
    debounceRef.current = null;
  };

  const clearSavedFlash = (): void => {
    if (savedFlashRef.current === null) return;
    window.clearTimeout(savedFlashRef.current);
    savedFlashRef.current = null;
  };

  const flashSaved = (value: string): void => {
    setLastFlashedValue(value);
    clearSavedFlash();
    setJustSaved(true);
    savedFlashRef.current = window.setTimeout(() => {
      savedFlashRef.current = null;
      setJustSaved(false);
    }, SAVED_FLASH_MS);
  };

  // Read the current store because external writes can arrive during debounce.
  const commitIfValid = (value: string): void => {
    const trimmed = value.trim();
    const validationError = worktreeBranchPrefixError(trimmed);
    if (validationError !== null) {
      setError(validationError);
      return;
    }
    // Flash for whitespace-only edits but stay quiet on a clean blur.
    const hadLocalEdit = hasLocalEditRef.current;
    setError(null);
    setHasLocalEdit(false);
    hasLocalEditRef.current = false;
    if (trimmed !== useSettingsStore.getState().worktreeBranchPrefix) {
      setWorktreeBranchPrefix(trimmed);
    }
    if (hadLocalEdit) flashSaved(trimmed);
  };

  const flush = (): void => {
    clearPendingDebounce();
    commitIfValid(draftRef.current);
  };

  // Allow reset of pending or invalid input even if the store holds the
  // default.
  const showReset = draft !== DEFAULT_WORKTREE_BRANCH_PREFIX;
  const previewPrefix = draft.trim();
  const previewBranch = `${previewPrefix}${previewSuffix}`;

  return (
    <SettingsRow
      row={GENERAL.definitions.branchPrefix}
      // Keep the live preview and validation alert in the same described
      // region.
      status={
        <div className="flex flex-col gap-1">
          <p>
            New branches start like{" "}
            <span className="font-medium text-foreground">{previewBranch}</span>{" "}
            unless a repository sets its own prefix in Repository settings
          </p>
          {error !== null ? (
            <p id={errorId} role="alert" className="text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      }
      // Below md the input wraps, so let it fill the available line.
      controlSpansLine
      control={
        // Source order is the only order, at every width. The reset slot
        // leads, so the field is inset by the width the slot reserves - that
        // reservation is what stops the input jumping when the button appears
        // mid-edit, and it is a fixed, quiet inset rather than a gap that
        // opens and closes under the caret. Reordering the two below `md`
        // would close the inset and break focus order instead: the slot holds
        // a labelled button, so the eye would reach the field first while the
        // keyboard and a screen reader still reached Reset first.
        <div className="flex w-full max-w-full flex-wrap items-center gap-1.5">
          <div className="flex size-7 shrink-0 items-center justify-center">
            {showReset ? (
              <TooltipWrapper
                label={RESET_TOOLTIP}
                side="top"
                sideOffset={undefined}
                align={undefined}
              >
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={RESET_TOOLTIP}
                  onClick={() => {
                    clearPendingDebounce();
                    draftRef.current = DEFAULT_WORKTREE_BRANCH_PREFIX;
                    setDraft(DEFAULT_WORKTREE_BRANCH_PREFIX);
                    setError(null);
                    setHasLocalEdit(false);
                    hasLocalEditRef.current = false;
                    setWorktreeBranchPrefix(DEFAULT_WORKTREE_BRANCH_PREFIX);
                    flashSaved(DEFAULT_WORKTREE_BRANCH_PREFIX);
                    prefixInputRef.current?.focus();
                  }}
                >
                  <RotateCcw className="size-3.5" />
                </Button>
              </TooltipWrapper>
            ) : null}
          </div>
          <Input
            ref={prefixInputRef}
            value={draft}
            aria-label="Branch prefix"
            aria-invalid={error !== null}
            aria-describedby={error !== null ? errorId : undefined}
            placeholder="traycer/"
            className="h-8 w-[min(45vw,11rem)] max-md:min-w-0 max-md:flex-1"
            onChange={(event) => {
              const next = event.target.value;
              draftRef.current = next;
              setDraft(next);
              setHasLocalEdit(true);
              hasLocalEditRef.current = true;
              clearSavedFlash();
              setJustSaved(false);
              const validationError = worktreeBranchPrefixError(next.trim());
              setError(validationError);
              clearPendingDebounce();
              if (validationError === null) {
                debounceRef.current = window.setTimeout(() => {
                  debounceRef.current = null;
                  commitIfValid(draftRef.current);
                }, SAVE_DEBOUNCE_MS);
              }
            }}
            onBlur={flush}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
            font="mono"
            size="sm"
          />
          <WorktreeBranchPrefixIndicator
            saving={error === null && hasLocalEdit}
            justSaved={error === null && !hasLocalEdit && justSaved}
          />
          {/* Inside the row, not after it: a sibling of the row would be the
              group card's last child in its place, and the row would keep a
              bottom border it is meant to drop when it is last. */}
          <WorktreeBranchPrefixLiveStatus
            saving={error === null && hasLocalEdit}
            justSaved={error === null && !hasLocalEdit && justSaved}
          />
        </div>
      }
    />
  );
}

// Announce saving and saved transitions because the visual indicator uses
// icons hidden from assistive technology.
function WorktreeBranchPrefixLiveStatus(props: {
  readonly saving: boolean;
  readonly justSaved: boolean;
}): ReactNode {
  let text: string | null = null;
  if (props.saving) {
    text = "Saving…";
  } else if (props.justSaved) {
    text = "Saved";
  }
  return (
    <span className="sr-only" role="status" aria-live="polite">
      {text}
    </span>
  );
}

function WorktreeBranchPrefixIndicator(props: {
  readonly saving: boolean;
  readonly justSaved: boolean;
}): ReactNode {
  if (props.saving) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="worktree-branch-prefix-saving-spinner"
        variant={undefined}
        tone="muted"
      />
    );
  }
  if (props.justSaved) {
    return (
      <Check
        className="size-3.5 text-[var(--term-ansi-green)]"
        data-testid="worktree-branch-prefix-saved-check"
      />
    );
  }
  return null;
}
