import { useSyncExternalStore } from "react";
import { isPhoneLayoutOnly } from "@/lib/mobile-app";

const PHONE = "(max-width: 590px)";
function subscribe(listener: () => void): () => void {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", listener);
  window.addEventListener("resize", listener);
  return () => {
    query.removeEventListener("change", listener);
    window.removeEventListener("resize", listener);
  };
}

export function useBotEditorSheet(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isPhoneLayoutOnly() || window.matchMedia(PHONE).matches,
    () => false,
  );
}
