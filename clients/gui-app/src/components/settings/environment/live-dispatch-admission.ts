import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import {
  guardHostDispatch,
  hostDispatchIsCurrent,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { HostDispatchAdmission } from "@/hooks/host/use-host-query";

/**
 * `admission`, dispatched only while `live` also says so. A computer is asked
 * before a write leaves, so what admitted the press can go in the meantime.
 */
export function admitWhileLive(
  admission: HostDispatchAdmission,
  live: () => boolean,
): HostDispatchAdmission {
  return {
    ...admission,
    signal: guardHostDispatch(
      anyAbortSignal([admission.signal]),
      () => live() && hostDispatchIsCurrent(admission.signal),
    ),
  };
}
