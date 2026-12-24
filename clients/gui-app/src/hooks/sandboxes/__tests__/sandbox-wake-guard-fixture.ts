import type { SandboxWakeGuard } from "@/hooks/sandboxes/use-sandbox-wake-guard";

const presses = {
  onPointerDownCapture: () => undefined,
  onKeyDownCapture: () => undefined,
};

/** A guard with nothing to ask, for a surface whose test starts no sandbox. */
export const IDLE_WAKE_GUARD: SandboxWakeGuard = {
  price: null,
  offer: null,
  presses,
  boxPresses: presses,
  takePress: () => undefined,
  admits: () => true,
  dismiss: () => undefined,
};
