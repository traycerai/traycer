import { useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HostUpdateStatusSlotContext } from "@/components/host/host-update-status-slot-context";

/** An update control's text, in the surface's own slot for it if it has one. */
export function HostUpdateStatusText(props: {
  readonly children: ReactNode;
}): ReactNode {
  const slot = useContext(HostUpdateStatusSlotContext);
  return slot === null ? props.children : createPortal(props.children, slot);
}
