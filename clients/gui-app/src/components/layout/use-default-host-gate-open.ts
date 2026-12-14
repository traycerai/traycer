import {
  gateBlocksApp,
  gateLatch,
  useHostReadinessController,
  useSurfaceReadiness,
} from "@/components/layout/host-readiness-controller-context";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";

/**
 * Whether the default-host readiness gate lets the app through on an ordinary
 * route: its verdict (`DefaultHostReadyGate`) with the Settings bypass left
 * out. The bypass shows Settings' routed page while the gate holds the rest of
 * the app; the Settings modal opens over a page of that app, so it is offered
 * only when this is `true`. The hostless sandbox start (a phone shell with no
 * host) is not counted: there Settings stays its routed page.
 */
export function useDefaultHostGateOpen(): boolean {
  const readiness = useSurfaceReadiness("default-host", null);
  const shellAdmission = useShellLocalPlaneAdmission();
  const controller = useHostReadinessController();
  return !gateBlocksApp({
    readiness,
    ...gateLatch(controller),
    signedIn: shellAdmission.admitted,
    bypassed: false,
  });
}
