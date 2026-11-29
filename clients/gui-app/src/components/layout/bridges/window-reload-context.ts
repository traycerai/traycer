import { createContext, use } from "react";

type RequestReload = (reload: () => void) => void;

export const WindowReloadContext = createContext<RequestReload | null>(null);

export function useWindowReloadRequest(): RequestReload | null {
  return use(WindowReloadContext);
}
