import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  useRenameEditor,
  type RenameEditorControl,
} from "@/hooks/epic/use-rename-editor";

export interface InlineRenameInputProps {
  readonly ref: RefObject<HTMLInputElement | null>;
  readonly value: string;
  readonly onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly onBlur: () => void;
  readonly onClick: (event: MouseEvent<HTMLInputElement>) => void;
  readonly onDoubleClick: (event: MouseEvent<HTMLInputElement>) => void;
  readonly onPointerDown: (event: PointerEvent<HTMLInputElement>) => void;
  readonly onContextMenu: (event: MouseEvent<HTMLInputElement>) => void;
}

export interface InlineRename {
  readonly isEditing: boolean;
  readonly startEditing: () => void;
  readonly inputProps: InlineRenameInputProps;
}

/**
 * Shared inline "edit this label" state machine for the header and canvas tab
 * strips (and anywhere a label turns into an in-place `<input>`). The caller
 * owns the input's presentation (className / aria / testid) and spreads
 * `inputProps` onto it.
 *
 * Two behaviours matter and are easy to get wrong when hand-rolled per call
 * site:
 *
 * - **Focus.** The edit is started from a context menu; focusing in a
 *   `setTimeout` races the menu's focus-restore. We focus after mount, then
 *   again on the next animation frame after the menu focus scope has finished
 *   closing. The menu must also set
 *   `onCloseAutoFocus={(e) => e.preventDefault()}` so Radix does not pull focus
 *   back to the trigger and instantly blur-commit the input.
 * - **Idempotency.** Enter / Escape and the input's `blur` can both try to
 *   settle the same edit. `settledRef` guarantees commit/cancel runs at most
 *   once per session, so a blur delivered while the input unmounts can't fire a
 *   second (stale) commit.
 *
 * `onCommit` receives the trimmed value and is called only when it is non-empty
 * and actually changed; pass a stable (memoised) callback to keep `inputProps`
 * referentially stable.
 *
 * A caller that hears how its write ended passes its own `editor` and marks the
 * rename sent in `onCommit`. A refusal then opens the edit again on its draft,
 * without taking the focus from wherever the person went meanwhile.
 */
export function useInlineRename(args: {
  readonly value: string;
  readonly canEdit: boolean;
  readonly onCommit: (next: string) => void;
  readonly isBlocked?: () => boolean;
  readonly editor?: RenameEditorControl;
}): InlineRename {
  const { value, canEdit, onCommit, isBlocked } = args;
  const ownEditor = useRenameEditor();
  const { isOpen: isEditing, refusedDraft, setOpen } = args.editor ?? ownEditor;
  const [editValue, setEditValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const settledRef = useRef(true);

  useLayoutEffect(() => {
    if (!isEditing) return;
    // A refused edit opens again with no press to start it.
    settledRef.current = false;
    if (refusedDraft !== null) return;
    const focusInput = () => {
      const input = inputRef.current;
      if (input === null) return;
      input.focus({ preventScroll: true });
      input.select();
    };
    focusInput();
    const frame = window.requestAnimationFrame(focusInput);
    return () => window.cancelAnimationFrame(frame);
  }, [isEditing, refusedDraft]);

  const startEditing = useCallback(() => {
    if (!canEdit || isBlocked?.() === true) return;
    settledRef.current = false;
    setEditValue(value);
    setOpen(true);
  }, [canEdit, isBlocked, setOpen, value]);

  const finish = useCallback(
    (commit: boolean) => {
      if (settledRef.current) return;
      if (commit && isBlocked?.() === true) return;
      settledRef.current = true;
      setOpen(false);
      if (!commit) return;
      const trimmed = editValue.trim();
      if (trimmed.length === 0 || trimmed === value) return;
      onCommit(trimmed);
    },
    [editValue, isBlocked, onCommit, setOpen, value],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      event.stopPropagation();
      // An IME's Enter/Escape confirms or cancels the composition, not the
      // edit. Prefer nativeEvent.isComposing: React's KeyboardEvent typing in
      // this package does not expose isComposing on the synthetic event.
      if (
        event.nativeEvent.isComposing ||
        // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports the IME-confirming Enter with isComposing already false; only keyCode 229 marks it, and there is no non-deprecated spelling
        event.keyCode === 229
      ) {
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    },
    [finish],
  );

  const inputProps = useMemo<InlineRenameInputProps>(
    () => ({
      ref: inputRef,
      value: editValue,
      onChange: (event: ChangeEvent<HTMLInputElement>) =>
        setEditValue(event.target.value),
      onKeyDown: handleKeyDown,
      onBlur: () => finish(true),
      onClick: (event: MouseEvent<HTMLInputElement>) => event.stopPropagation(),
      onDoubleClick: (event: MouseEvent<HTMLInputElement>) =>
        event.stopPropagation(),
      onPointerDown: (event: PointerEvent<HTMLInputElement>) =>
        event.stopPropagation(),
      // Keep the right-click from bubbling to the tab's ContextMenuTrigger, so
      // the input's native cut/copy/paste menu shows instead of the tab menu
      // (opening which would blur-commit the edit).
      onContextMenu: (event: MouseEvent<HTMLInputElement>) =>
        event.stopPropagation(),
    }),
    [editValue, finish, handleKeyDown],
  );

  return { isEditing, startEditing, inputProps };
}
