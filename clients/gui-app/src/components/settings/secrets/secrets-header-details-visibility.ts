import { createContext, useContext, useLayoutEffect } from "react";

/** Whether a Secrets form below the header has taken its `Details` away. */
export const SecretsHeaderDetailsHidden = createContext(false);

export const SetSecretsHeaderDetailsHidden = createContext<
  (hidden: boolean) => void
>(() => undefined);

/** While the calling form is drawn, the page's header has no `Details`. */
export function useHideSecretsHeaderDetails(): void {
  const setHidden = useContext(SetSecretsHeaderDetailsHidden);
  useLayoutEffect(() => {
    setHidden(true);
    return () => setHidden(false);
  }, [setHidden]);
}
