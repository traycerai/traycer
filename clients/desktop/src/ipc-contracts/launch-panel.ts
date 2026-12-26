// Geometry only. The renderer never supplies a window ID or a route.
export interface LaunchPanel {
  readonly strip: {
    readonly side: "left" | "right";
    readonly width: number;
  } | null;
  readonly side: "left" | "right";
  readonly width: number;
  readonly folded: boolean;
}

export function parseLaunchPanel(value: unknown): LaunchPanel | null {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 4 ||
    !("strip" in value) ||
    !("side" in value) ||
    (value.side !== "left" && value.side !== "right") ||
    !("width" in value) ||
    typeof value.width !== "number" ||
    !Number.isInteger(value.width) ||
    value.width < 200 ||
    value.width > 600 ||
    !("folded" in value) ||
    typeof value.folded !== "boolean"
  )
    return null;
  const panel = {
    side: value.side,
    width: value.width,
    folded: value.folded,
  } as const;
  const strip = value.strip;
  if (strip === null) return { ...panel, strip: null };
  if (
    !strip ||
    typeof strip !== "object" ||
    Array.isArray(strip) ||
    Object.keys(strip).length !== 2 ||
    !("side" in strip) ||
    (strip.side !== "left" && strip.side !== "right") ||
    !("width" in strip) ||
    typeof strip.width !== "number" ||
    !Number.isFinite(strip.width) ||
    (strip.width !== 60 && (strip.width < 192 || strip.width > 400))
  )
    return null;
  return { ...panel, strip: { side: strip.side, width: strip.width } };
}
