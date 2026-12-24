import { useRef, type ReactNode } from "react";
import {
  SurfaceHoldContext,
  useSessionHold,
  useSurfaceHold,
} from "@/components/epic-canvas/surface-host/surface-hold";

/** A bar of the task that waits with its session (`SurfaceHold`). */
export function SessionHeldSurface(props: {
  readonly children: ReactNode;
}): ReactNode {
  const elementRef = useRef<HTMLDivElement | null>(null);
  const hold = useSessionHold();
  const held = useSurfaceHold(hold, elementRef);
  return (
    <div
      ref={elementRef}
      inert={held.inert}
      className={held.className ?? undefined}
    >
      <SurfaceHoldContext value={hold}>{props.children}</SurfaceHoldContext>
    </div>
  );
}
