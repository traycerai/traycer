import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import {
  createBuilding,
  type Building,
} from "@/components/whats-new/building/building";
import type { TourScene } from "@/components/whats-new/building/scene";

/** The building behind the tour. It follows `scene` by itself. */
export function WhatsNewStage(props: {
  readonly scene: TourScene;
  readonly calm: boolean;
  /** Presses the telephone of the Calls floor; null on any other. */
  readonly onPhone: (() => void) | null;
}): ReactNode {
  const { scene, calm, onPhone } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const groundRef = useRef<HTMLDivElement | null>(null);
  const buildingRef = useRef<Building | null>(null);

  const start = useEffectEvent(
    (canvas: HTMLCanvasElement, ground: HTMLElement) =>
      createBuilding({ canvas, ground, scene, calm }),
  );
  useEffect(() => {
    if (canvasRef.current === null || groundRef.current === null) return;
    const building = start(canvasRef.current, groundRef.current);
    buildingRef.current = building;
    return () => {
      buildingRef.current = null;
      building.dispose();
    };
  }, []);
  useEffect(() => {
    buildingRef.current?.show(scene);
  }, [scene]);

  return (
    <>
      <canvas
        ref={canvasRef}
        className="whats-new-world"
        role="img"
        aria-label="A cutaway pixel building at night, with bots working on six floors"
      />
      <div className="whats-new-shade" aria-hidden="true" />
      <div ref={groundRef} className="whats-new-ground">
        {onPhone === null ? null : (
          <button
            type="button"
            tabIndex={-1}
            ref={keepNoticesAbove}
            className="whats-new-telephone"
            aria-label="Play the call"
            onClick={onPhone}
          />
        )}
      </div>
    </>
  );
}
