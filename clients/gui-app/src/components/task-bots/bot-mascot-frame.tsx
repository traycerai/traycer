import type { ReactElement } from "react";
import { Avatar } from "@/components/ui/avatar";
import {
  drawMascotMark,
  type MascotLook,
  type MascotMarkSize,
  type MascotPose,
} from "@/lib/task-bots/mascot-mark";

export type IdentityAvatarSize = "xs" | "sm" | "default" | "lg" | "xl";

/** Compact inline slot sizes narrower than a 16px `xs` avatar. */
export type BotMascotSlotSize = 12 | 14;
export type BotMascotSize = IdentityAvatarSize | BotMascotSlotSize;

/** The avatar box an inline slot size narrows `xs` to. */
const SLOT_CLASS: Readonly<Record<BotMascotSlotSize, string>> = {
  12: "data-[size=xs]:size-3",
  14: "data-[size=xs]:size-3.5",
};

const MASCOT_SIZE: Readonly<Record<IdentityAvatarSize, MascotMarkSize>> = {
  xs: 16,
  sm: 24,
  default: 32,
  lg: 40,
  xl: 64,
};

/**
 * A mascot in a bot's box, drawn straight on the page: no fill behind it and
 * no clip over it, so the figure's own outline is its shape.
 *
 * Inline 14px slots draw the same 7×7 small grid at 2px/cell with no padding;
 * 12px slots scale that 14px drawing symmetrically without `crispEdges` so
 * neither eye drops a pixel on 1x displays.
 */
export function BotMascotFrame(props: {
  readonly mascot: MascotLook;
  readonly pose: MascotPose;
  readonly size: BotMascotSize;
  readonly testId: string;
}): ReactElement {
  const { mascot, pose, size, testId } = props;
  const avatarSize: IdentityAvatarSize = typeof size === "number" ? "xs" : size;
  const markSize: MascotMarkSize =
    typeof size === "number" ? 14 : MASCOT_SIZE[size];
  const slotClass = typeof size === "number" ? SLOT_CLASS[size] : undefined;
  return (
    <Avatar
      shape="squircle"
      size={avatarSize}
      className={slotClass}
      data-testid={testId}
      data-identity="bot"
    >
      <MascotMarkSvg
        mascot={mascot}
        pose={pose}
        size={markSize}
        crisp={size !== 12}
      />
    </Avatar>
  );
}

/**
 * The mascot, one path per colour, drawn in whole pixels of the avatar's own
 * size and scaled with it only where the root font is not 16px.
 */
function MascotMarkSvg(props: {
  readonly mascot: MascotLook;
  readonly pose: MascotPose;
  readonly size: MascotMarkSize;
  readonly crisp: boolean;
}): ReactElement {
  const drawing = drawMascotMark(props.mascot, props.size, props.pose);
  return (
    <svg
      viewBox={drawing.viewBox}
      aria-hidden="true"
      focusable="false"
      shapeRendering={props.crisp ? "crispEdges" : undefined}
      className="size-full"
      data-slot="bot-mascot"
    >
      {drawing.layers.map((layer) => (
        <path key={layer.fill} d={layer.path} fill={layer.fill} />
      ))}
    </svg>
  );
}
