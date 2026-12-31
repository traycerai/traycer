import { type ReactNode } from "react";
import { DefaultHostReadyGate } from "@/components/layout/host-readiness-controller";

/**
 * Share the controller above RouterProvider with the stream bridges so
 * routes see the same lifecycle without a second subscription. See
 * DefaultHostReadyGate for the blocking policy.
 */
export function HostReadyGate(props: {
  readonly children: ReactNode;
}): ReactNode {
  return <DefaultHostReadyGate>{props.children}</DefaultHostReadyGate>;
}
