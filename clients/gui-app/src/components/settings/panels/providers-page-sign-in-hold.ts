import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

type HoldPage = () => () => void;

/**
 * The Providers Settings page's sign-in dialogs live inside its list: a failed
 * list read that replaced the page would take an open sign-in, and the result
 * it is settling, with it.
 */
const ProvidersPageSignInHoldContext = createContext<HoldPage | null>(null);

export const ProvidersPageSignInHoldProvider =
  ProvidersPageSignInHoldContext.Provider;

/** Whether any sign-in flow on the page holds an attempt, and how one says so. */
export function useProvidersPageSignInHolds(): {
  readonly held: boolean;
  readonly hold: HoldPage;
} {
  const [count, setCount] = useState(0);
  const hold = useCallback((): (() => void) => {
    setCount((current) => current + 1);
    return () => setCount((current) => current - 1);
  }, []);
  return { held: count > 0, hold };
}

/** Outside the Settings page there is no page to keep, and this does nothing. */
export function useHoldProvidersPageForSignIn(holding: boolean): void {
  const hold = useContext(ProvidersPageSignInHoldContext);
  useEffect(() => {
    if (!holding || hold === null) return;
    return hold();
  }, [hold, holding]);
}
