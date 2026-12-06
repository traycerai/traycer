import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

interface SettingsPageHost {
  readonly hostId: string | null;
  readonly capture: (hostId: string) => void;
}

export const SettingsDefaultHost = createContext<SettingsPageHost | null>(null);

/** The first resolved default belongs to this page for its lifetime. */
export function useOpenSettingsHost(): SettingsPageHost {
  const [hostId, setHostId] = useState<string | null>(null);
  const capture = useCallback(
    (id: string) => setHostId((prior) => prior ?? id),
    [],
  );
  const parent = useContext(SettingsDefaultHost);
  const local = useMemo(() => ({ hostId, capture }), [hostId, capture]);
  return parent ?? local;
}

export function useSettingsDefaultHostId(
  effectiveHostId: string | null,
): string | null {
  return useContext(SettingsDefaultHost)?.hostId ?? effectiveHostId;
}

export function useSettingsDefaultHostCapture():
  | ((hostId: string) => void)
  | undefined {
  return useContext(SettingsDefaultHost)?.capture;
}
