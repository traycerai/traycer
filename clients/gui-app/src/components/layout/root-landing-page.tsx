import { AuthLandingPage } from "@/components/auth/auth-landing-page";
import { useShellLocalPlaneAdmission } from "@/hooks/auth/use-shell-local-plane-admission";

/**
 * Root index route body.
 *
 * Use shell admission because an unverified session can still read local
 * workspaces offline. Relay-only shells have no local host to serve them.
 * DefaultHostReadyGate handles readiness after admission.
 *
 * Everything cloud-backed inside the workspace keeps gating on `signed-in` and
 * stays gated.
 */
export function RootLandingPage() {
  const admission = useShellLocalPlaneAdmission();

  if (!admission.admitted) {
    return <AuthLandingPage refusal={admission.refusal} />;
  }

  return null;
}
