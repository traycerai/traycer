import type { CSSProperties, ReactNode } from "react";
import { SPRITE_ICON_COLORS } from "@traycer/protocol/host/environment/sprite-sheets";
import { spriteCellCrop } from "@/lib/task-bots/sprite-sheet";
import type { LoadedSpriteSheet } from "./use-task-sprite-sheet-source";

export function AvatarSheetIcon({
  image,
  cell,
}: {
  readonly image: LoadedSpriteSheet;
  readonly cell: number;
}): ReactNode {
  const crop = spriteCellCrop(image.columns, image.rows, cell);
  return crop === null ? null : (
    <span
      className="block size-6 rounded-md bg-no-repeat [background-color:var(--sprite-color)] [background-image:var(--sprite-image)] [background-position:var(--sprite-position)] [background-size:var(--sprite-size)] [image-rendering:pixelated]"
      style={
        {
          "--sprite-color":
            SPRITE_ICON_COLORS[cell % SPRITE_ICON_COLORS.length],
          "--sprite-image": `url("${image.url}")`,
          "--sprite-size": crop.backgroundSize,
          "--sprite-position": crop.backgroundPosition,
        } as CSSProperties
      }
    />
  );
}
