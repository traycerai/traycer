import { createContext, useContext, useLayoutEffect } from "react";

/** Whether the Secrets page below the header has taken its `Details` away. */
export const SecretsHeaderDetailsHidden = createContext(false);

export const SetSecretsHeaderDetailsHidden = createContext<
  (hidden: boolean) => void
>(() => undefined);

export function useSecretsHeaderDetailsHidden(hidden: boolean): void {
  const setHidden = useContext(SetSecretsHeaderDetailsHidden);
  useLayoutEffect(() => {
    if (!hidden) return;
    setHidden(true);
    return () => setHidden(false);
  }, [setHidden, hidden]);
}
