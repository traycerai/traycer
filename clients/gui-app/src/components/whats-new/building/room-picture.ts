import { drawBehind, drawInFront, RESIDENTS } from "./living";
import {
  createMascots,
  fill,
  MASCOT_CELLS,
  repeatableRandom,
  surfaceOf,
  type Surface,
} from "./pixels";
import { drawRooms, ROOM_HEIGHT, ROOM_WIDTH } from "./rooms";
import { FLOOR, type FloorIndex, type WhatsNewOpening } from "./scene";

/** How far into its work a room is shown, in seconds. */
const MOMENT = 2;
const RESIDENT_SIZE = MASCOT_CELLS * 2;

/** The rooms of the building as small still pictures, all in their light. */
export function drawRoomPictures(
  opening: WhatsNewOpening,
): Readonly<Record<FloorIndex, HTMLCanvasElement>> {
  const rooms = drawRooms(repeatableRandom(7));
  const mascot = createMascots();
  const draw = (floor: FloorIndex): HTMLCanvasElement => {
    const g: Surface = surfaceOf(ROOM_WIDTH, ROOM_HEIGHT);
    fill(g, [0, 0, ROOM_WIDTH, ROOM_HEIGHT], "#0d2a33");
    // The environment floor papers its own wall behind its furniture.
    if (floor !== FLOOR.environments) g.drawImage(rooms[floor].canvas, 0, 0);
    drawBehind(
      g,
      floor,
      {
        furniture: rooms[FLOOR.environments].canvas,
        caller: "team-chat",
        opening,
        lit: true,
        asleep: false,
      },
      MOMENT,
    );
    g.imageSmoothingEnabled = false;
    for (const [x, up, look] of RESIDENTS[floor]) {
      g.drawImage(
        mascot(look, "working", 0),
        x - RESIDENT_SIZE / 2,
        ROOM_HEIGHT - up - RESIDENT_SIZE,
        RESIDENT_SIZE,
        RESIDENT_SIZE,
      );
    }
    drawInFront(g, floor, MOMENT);
    return g.canvas;
  };
  return {
    [FLOOR.bots]: draw(FLOOR.bots),
    [FLOOR.calls]: draw(FLOOR.calls),
    [FLOOR.connectors]: draw(FLOOR.connectors),
    [FLOOR.factories]: draw(FLOOR.factories),
    [FLOOR.environments]: draw(FLOOR.environments),
    [FLOOR.sandboxes]: draw(FLOOR.sandboxes),
  };
}
