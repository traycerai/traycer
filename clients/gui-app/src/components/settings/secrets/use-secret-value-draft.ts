import {
  useCallback,
  useEffect,
  useEffectEvent,
  useState,
  type RefObject,
} from "react";

export interface SecretValueDraft {
  readonly value: string;
  /** Renewed with every change of the value, and says nothing of it. */
  readonly id: symbol;
  readonly revealed: boolean;
  readonly setValue: (value: string) => void;
  readonly setRevealed: (revealed: boolean) => void;
  /** Drops the value and hides it again. */
  readonly clear: () => void;
}

function typedValue(value: string): Pick<SecretValueDraft, "value" | "id"> {
  return { value, id: Symbol() };
}

/** A typed value, dropped and hidden again when the page is hidden. */
export function useSecretValueDraft(): SecretValueDraft {
  const [{ value, id }, setTyped] = useState(() => typedValue(""));
  const [revealed, setRevealed] = useState(false);
  const setValue = useCallback((next: string): void => {
    setTyped(typedValue(next));
  }, []);
  const clear = useCallback((): void => {
    setValue("");
    setRevealed(false);
  }, [setValue]);
  useEffect(() => {
    window.addEventListener("pagehide", clear);
    return () => window.removeEventListener("pagehide", clear);
  }, [clear]);
  return { value, id, revealed, setValue, setRevealed, clear };
}

/**
 * Enter held down repeats: only a fresh press acts. For a control a held key
 * would reach once a write parks focus on it, or hands focus back to it.
 */
export function ignoreHeldEnter(event: {
  readonly key: string;
  readonly repeat: boolean;
  readonly preventDefault: () => void;
}): void {
  if (event.key === "Enter" && event.repeat) event.preventDefault();
}

/**
 * Inside `form`, Enter held down submits nothing past its first press,
 * whether on Save or in a field: a held key never sends what an answer just
 * changed.
 */
export function useHeldEnterIgnored(
  form: RefObject<HTMLFormElement | null>,
): void {
  useEffect(() => {
    const element = form.current;
    if (element === null) return;
    element.addEventListener("keydown", ignoreHeldEnter);
    return () => element.removeEventListener("keydown", ignoreHeldEnter);
  }, [form]);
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
