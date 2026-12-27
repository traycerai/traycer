import type { ReactNode } from "react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { MASCOT_CELLS } from "@/components/whats-new/building/pixels";
import { chatMascot, mascotFills } from "@/lib/task-bots/mascot-mark";

/** A bot's face, in the app's own mascot art. */
export function MascotFace(props: {
  readonly look: ChatAppearance;
}): ReactNode {
  const rows = mascotFills(chatMascot("whats-new", props.look), {
    expression: "idle",
    beat: 0,
  });
  const cellsByColor = new Map<string, string>();
  rows.forEach((row, y) => {
    row.forEach((color, x) => {
      if (color === null) return;
      const drawn = cellsByColor.get(color) ?? "";
      cellsByColor.set(color, `${drawn}M${x} ${y}h1v1h-1z`);
    });
  });
  return (
    <svg
      viewBox={`0 0 ${MASCOT_CELLS} ${MASCOT_CELLS}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {Array.from(cellsByColor, ([color, cells]) => (
        <path key={color} d={cells} fill={color} />
      ))}
    </svg>
  );
}
