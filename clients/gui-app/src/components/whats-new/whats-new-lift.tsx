import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Building2 } from "lucide-react";
import { drawRoomPictures } from "@/components/whats-new/building/room-picture";
import {
  floorOf,
  isSetupStep,
  type FloorIndex,
  type TourStep,
  type WhatsNewOpening,
} from "@/components/whats-new/building/scene";
import { FLOORS, SETUP } from "@/components/whats-new/whats-new-words";

const LIFT_ID = "whats-new-lift";

interface LiftProps {
  readonly stops: readonly TourStep[];
  readonly step: TourStep;
  /** The floors whose light has been on. */
  readonly lit: ReadonlySet<FloorIndex>;
  readonly opening: WhatsNewOpening;
  /** The building is up over a window too small to keep it in view. */
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  readonly onGo: (step: TourStep) => void;
}

/**
 * The building as the way to any floor: its rooms by name, the lift beside the
 * one in view. A small window has it behind `WhatsNewWhere`.
 */
export function WhatsNewLift(props: LiftProps): ReactNode {
  const { stops, step, lit, opening, open, onOpen, onGo } = props;
  const [pictures] = useState(() => drawRoomPictures(opening));
  const floor = floorOf(step);
  const floors = stops.filter((stop) => typeof stop === "number");
  const go = (to: TourStep): void => {
    onOpen(false);
    onGo(to);
  };
  return (
    <>
      {open ? (
        <button
          type="button"
          tabIndex={-1}
          className="whats-new-lift-behind"
          aria-label="Close the building"
          onClick={() => onOpen(false)}
        />
      ) : null}
      <nav
        id={LIFT_ID}
        className="whats-new-lift"
        aria-label="Floors"
        data-open={open ? "" : undefined}
      >
        {stops.filter(isSetupStep).map((stop) => (
          <button
            key={stop}
            type="button"
            className="whats-new-door"
            aria-current={stop === step ? "step" : undefined}
            onClick={() => go(stop)}
          >
            {SETUP[stop].label}
          </button>
        ))}
        {floors.length === 0 ? null : (
          <ol className="whats-new-rooms">
            {floors.map((stop) => (
              <li key={stop}>
                <button
                  type="button"
                  aria-label={`Floor ${String(stop + 1)}, ${FLOORS[stop].label}`}
                  aria-current={stop === step ? "step" : undefined}
                  data-lit={lit.has(stop) ? "" : undefined}
                  onClick={() => go(stop)}
                >
                  <RoomPicture picture={pictures[stop]} />
                  <span>
                    <b>{stop + 1}</b> {FLOORS[stop].label}
                  </span>
                </button>
              </li>
            ))}
            {floor === null ? null : (
              <i
                aria-hidden="true"
                className="whats-new-car"
                style={{ "--floor": floor } as CSSProperties}
              />
            )}
          </ol>
        )}
      </nav>
    </>
  );
}

function RoomPicture(props: {
  readonly picture: HTMLCanvasElement;
}): ReactNode {
  const { picture } = props;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    canvasRef.current?.getContext("2d")?.drawImage(picture, 0, 0);
  }, [picture]);
  return (
    <canvas ref={canvasRef} width={picture.width} height={picture.height} />
  );
}

/** Says where the person is, and opens the building in a small window. */
export function WhatsNewWhere(props: {
  readonly step: TourStep;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
}): ReactNode {
  const { step, open, onOpen } = props;
  const floor = floorOf(step);
  return (
    <button
      type="button"
      className="whats-new-where"
      aria-label="All floors"
      aria-expanded={open}
      aria-controls={LIFT_ID}
      onClick={() => onOpen(!open)}
    >
      <Building2 aria-hidden="true" />
      <span>
        {floor === null
          ? "All floors"
          : `${String(floor + 1)} of ${String(Object.keys(FLOORS).length)}`}
      </span>
    </button>
  );
}
