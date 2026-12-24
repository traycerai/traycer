import { converter } from "culori";

export function compositeColor(fill: string, under: string): string {
  const rgb = converter("rgb");
  const layer = rgb(fill);
  const base = rgb(under);
  if (layer === undefined || base === undefined)
    throw new Error(`Cannot parse ${fill}, ${under}`);
  const alpha = layer.alpha ?? 1;
  const channel = (a: number, b: number) =>
    Math.round(255 * Math.min(1, Math.max(0, a * alpha + b * (1 - alpha))));
  return `rgb(${channel(layer.r, base.r)}, ${channel(layer.g, base.g)}, ${channel(layer.b, base.b)})`;
}

export function paintedContrast(
  ink: string,
  fill: string,
  under: string,
): number {
  const rgb = converter("rgb");
  const color = rgb(ink);
  const layer = rgb(fill);
  const base = rgb(under);
  if (color === undefined || layer === undefined || base === undefined)
    throw new Error(`Cannot parse ${ink}, ${fill}, ${under}`);
  const alpha = layer.alpha ?? 1;
  const luminance = (r: number, g: number, b: number) => {
    const channel = (n: number) => {
      const c = Math.min(1, Math.max(0, n));
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const r = layer.r * alpha + base.r * (1 - alpha);
  const g = layer.g * alpha + base.g * (1 - alpha);
  const b = layer.b * alpha + base.b * (1 - alpha);
  const inkAlpha = color.alpha ?? 1;
  const fg = luminance(
    color.r * inkAlpha + r * (1 - inkAlpha),
    color.g * inkAlpha + g * (1 - inkAlpha),
    color.b * inkAlpha + b * (1 - inkAlpha),
  );
  const bg = luminance(r, g, b);
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}
