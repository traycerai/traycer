import type { DefaultHostReadinessPresentation } from "@/components/layout/host-readiness-controller-context";
import type { HostCompatibility } from "@/lib/host/compatibility-state";

/**
 * Reduce the compatibility verdict to diagnostics for a pre-filled report.
 *
 * It lives in its own module rather than as an export beside the controller
 * because the controller exports components, and a non-component export
 * alongside them trips `react-refresh/only-export-components` - the rule whose
 * whole purpose is to stop a module mixing the two, since Fast Refresh cannot
 * safely re-run a mixed module. Tests can check the mapping without mounting.
 */
export function compatibilityPresentation(
  compatibility: HostCompatibility,
): DefaultHostReadinessPresentation["compatibility"] {
  if (compatibility.status === "failed") {
    return {
      status: "failed",
      degraded: false,
      unreachable: compatibility.unreachable,
      hostStatus: null,
    };
  }
  if (compatibility.status === "incompatible") {
    return {
      status: "incompatible",
      degraded: false,
      unreachable: false,
      hostStatus: null,
    };
  }
  if (compatibility.status === "checking") {
    return {
      status: "checking",
      degraded: false,
      unreachable: false,
      hostStatus: null,
    };
  }
  return {
    status: "compatible",
    degraded: compatibility.degraded,
    unreachable: false,
    hostStatus: compatibility.hostStatus,
  };
}
