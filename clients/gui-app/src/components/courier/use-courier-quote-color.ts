import { useReplyQuoteBot } from "@/components/courier/detailed-bot-context";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { readBotAppearance } from "@/lib/task-bots/bot-appearance";
import { chatMascotColor, MASCOT_INK } from "@/lib/task-bots/mascot-mark";

/**
 * OKLab lightness ceilings/floors that keep any sRGB hue at least 4.5:1
 * against all reply-quote grounds — bot strip (`bg-foreground/6` on `--card`),
 * bot hover (`bg-foreground/8` on `--card`), composer reply bar (`bg-foreground/6`
 * over the `bg-foreground/3` composer shell on `--card`/`--background`), person
 * strip (`--background`), and person hover (`--muted`) — in every built-in
 * theme preset.
 */
const LIGHT_MAX_L = 0.42;
const DARK_MIN_L = 0.85;
const CHROMA_SEARCH_STEPS = 24;
const MAX_CACHE = 256;

export interface CourierQuoteColorPair {
  readonly light: string;
  readonly dark: string;
}

const PAIR_CACHE = new Map<string, CourierQuoteColorPair>();

function srgbByteToLinear(byte: number): number {
  const n = byte / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function linearToSrgbHexChannel(linear: number): string {
  const clamped = Math.min(1, Math.max(0, linear));
  const encoded =
    clamped <= 0.0031308
      ? clamped * 12.92
      : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(encoded * 255)
    .toString(16)
    .padStart(2, "0");
}

function hexToOklab(hex: string): readonly [number, number, number] {
  const r = srgbByteToLinear(Number.parseInt(hex.slice(1, 3), 16));
  const g = srgbByteToLinear(Number.parseInt(hex.slice(3, 5), 16));
  const b = srgbByteToLinear(Number.parseInt(hex.slice(5, 7), 16));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinearSrgb(
  L: number,
  a: number,
  b: number,
): readonly [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l3 = l_ ** 3;
  const m3 = m_ ** 3;
  const s3 = s_ ** 3;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
}

function inSrgbGamut([r, g, b]: readonly [number, number, number]): boolean {
  return r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1;
}

/** A mascot colour as its lowercase hex and its OKLCH lightness, chroma and hue. */
interface OklchSource {
  readonly normalizedHex: string;
  readonly L0: number;
  readonly C0: number;
  readonly cosH: number;
  readonly sinH: number;
}

function clampLightnessToHex(source: OklchSource, targetL: number): string {
  const { normalizedHex, L0, C0, cosH, sinH } = source;
  if (targetL === L0) return normalizedHex;
  if (C0 === 0) {
    const rgb = oklabToLinearSrgb(targetL, 0, 0);
    return `#${linearToSrgbHexChannel(rgb[0])}${linearToSrgbHexChannel(rgb[1])}${linearToSrgbHexChannel(rgb[2])}`;
  }
  const full = oklabToLinearSrgb(targetL, C0 * cosH, C0 * sinH);
  if (inSrgbGamut(full)) {
    return `#${linearToSrgbHexChannel(full[0])}${linearToSrgbHexChannel(full[1])}${linearToSrgbHexChannel(full[2])}`;
  }
  let lo = 0;
  let hi = C0;
  for (let i = 0; i < CHROMA_SEARCH_STEPS; i += 1) {
    const mid = (lo + hi) / 2;
    if (inSrgbGamut(oklabToLinearSrgb(targetL, mid * cosH, mid * sinH))) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const fitted = oklabToLinearSrgb(targetL, lo * cosH, lo * sinH);
  return `#${linearToSrgbHexChannel(fitted[0])}${linearToSrgbHexChannel(fitted[1])}${linearToSrgbHexChannel(fitted[2])}`;
}

/**
 * The light and dark text-safe sRGB hex pair for a bot's `#rrggbb` mascot
 * colour: keeps its OKLCH hue and the highest in-gamut chroma while clamping
 * lightness (`L <= 0.42` for light, `L >= 0.85` for dark) so the author's name
 * stays at least 4.5:1 on every quote strip ground in every built-in preset.
 * Memoised per colour so rows do not recompute on render.
 */
export function courierQuoteColorPair(hex: string): CourierQuoteColorPair {
  const key = hex.toLowerCase();
  const cached = PAIR_CACHE.get(key);
  if (cached !== undefined) return cached;
  const [L0, a0, b0] = hexToOklab(key);
  const C0 = Math.hypot(a0, b0);
  const cosH = C0 === 0 ? 0 : a0 / C0;
  const sinH = C0 === 0 ? 0 : b0 / C0;
  const source: OklchSource = { normalizedHex: key, L0, C0, cosH, sinH };
  const pair: CourierQuoteColorPair = {
    light: clampLightnessToHex(source, Math.min(L0, LIGHT_MAX_L)),
    dark: clampLightnessToHex(source, Math.max(L0, DARK_MIN_L)),
  };
  PAIR_CACHE.set(key, pair);
  if (PAIR_CACHE.size > MAX_CACHE) {
    const oldest = PAIR_CACHE.keys().next();
    if (!oldest.done) PAIR_CACHE.delete(oldest.value);
  }
  return pair;
}

/**
 * The CSS colour value for `--qc` (the quote author's name): `light-dark(...)`
 * over the contrast-clamped pair for a mascot colour, or `var(--foreground)`
 * for ink and when there is no colour.
 */
export function courierQuoteColor(hex: string | null): string {
  if (hex === null || hex === MASCOT_INK) return "var(--foreground)";
  const { light, dark } = courierQuoteColorPair(hex);
  return `light-dark(${light}, ${dark})`;
}

/** {@link useCourierQuoteColor} for the bot's chat a message is drawn in. */
export function useCourierBubbleQuoteColor(): string {
  return useCourierQuoteColor(useReplyQuoteBot()?.chatId ?? null);
}

/**
 * The colour of a quote's author name in `chatId`'s conversation, for its
 * `--qc`: its bot's mascot colour (the thread's bot's for a thread) clamped to
 * text-safe light and dark hexes via `light-dark(...)`. Falls back to
 * `var(--foreground)` outside a bot's conversation or for a chat the task does
 * not hold.
 */
export function useCourierQuoteColor(chatId: string | null): string {
  const color = useMaybeEpicStore((s) => {
    if (chatId === null || !Object.hasOwn(s.chats.byId, chatId)) return null;
    const chat = s.chats.byId[chatId];
    const botId = chat.threadOf ?? chatId;
    const bot = Object.hasOwn(s.chats.byId, botId) ? s.chats.byId[botId] : chat;
    const appearance = readBotAppearance(s.epicId, bot.appearance ?? null);
    return chatMascotColor(bot.id, appearance);
  }, null);
  return courierQuoteColor(color);
}
