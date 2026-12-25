import {
  useCallback,
  useEffect,
  useEffectEvent,
  useState,
  type RefObject,
} from "react";

export interface SecretValueDraft {
  readonly value: string;
  readonly revealed: boolean;
  readonly setValue: (value: string) => void;
  readonly setRevealed: (revealed: boolean) => void;
  /** Drops the value and hides it again. */
  readonly clear: () => void;
}

/** A typed value, dropped and hidden again when the page is hidden. */
export function useSecretValueDraft(): SecretValueDraft {
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const clear = useCallback((): void => {
    setValue("");
    setRevealed(false);
  }, []);
  useEffect(() => {
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, [clear]);
  return { value, revealed, setValue, setRevealed, clear };
}

/** Escape inside `form` runs `dismiss`; nothing while it is null. */
export function useEscapeDismiss(
  form: RefObject<HTMLFormElement | null>,
  dismiss: (() => void) | null,
): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== "Escape" || dismiss === null) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  });
  useEffect(() => {
    const element = form.current;
    if (element === null) return;
    element.addEventListener("keydown", onKeyDown);
    return () => element.removeEventListener("keydown", onKeyDown);
  }, [form]);
}
