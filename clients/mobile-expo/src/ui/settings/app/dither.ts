import { Directory, File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { useEffect, useState } from "react";
import type { LayoutRectangle } from "react-native";
import {
  ditherRows,
  ditherRowsPerChannel,
  yieldImageWork,
  type AppearanceRamp,
  type AppearanceRampColor,
} from "@/lib/appearance/appearance-image-processing";
import { useAppearance } from "../../appearance";
import { decodePng, encodeEnlargedPng } from "./png";

/** One dot, in points. */
const CELL = 2;
/** Pixels each dot is drawn with, enough to keep its edges hard. */
const DOT_PIXELS = 3;
const SETTLE_MS = 100;
export type Surface = "page" | "preview";

/**
 * How many pictures stay on disk: the start page in light and dark, and a
 * screenful of tiles in Settings at the strength being tried.
 */
const KEPT: Readonly<Record<Surface, number>> = { page: 2, preview: 24 };

/** Finished pictures, each named by what it shows. */
const folder = new Directory(Paths.cache, "wallpaper-dots");

function pictureName(uri: string, ...look: readonly (string | number)[]) {
  const source = uri.split("/").slice(-2).join("-");
  return `${[source, ...look].join("-").replace(/[^\w-]+/g, "_")}.png`;
}

function finished(name: string): string | null {
  const picture = new File(folder, name);
  return picture.exists ? picture.uri : null;
}

function keep(surface: Surface, name: string, bytes: Uint8Array): string {
  folder.create({ intermediates: true, idempotent: true });
  const older = folder
    .list()
    .filter((entry) => entry instanceof File)
    .filter((file) => file.name.startsWith(`${surface}-`))
    .sort((a, b) => (a.modificationTime ?? 0) - (b.modificationTime ?? 0));
  for (const file of older.slice(
    0,
    Math.max(0, older.length + 1 - KEPT[surface]),
  ))
    file.delete();
  const picture = new File(folder, name);
  picture.create({ overwrite: true });
  picture.writeSync(bytes);
  return picture.uri;
}

function channels(color: string): AppearanceRampColor {
  const value = Number.parseInt(color.slice(1, 7), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** Page color, then the accent, then the accent lifted 55% toward white. */
function accentRamp(background: string, accent: string): AppearanceRamp {
  const [red, green, blue] = channels(accent);
  const lift = (value: number) => value + (255 - value) * 0.55;
  return [
    channels(background),
    [red, green, blue],
    [lift(red), lift(green), lift(blue)],
  ];
}

interface Dots {
  readonly uri: string;
  readonly width: number;
  readonly height: number;
  readonly levels: number;
  readonly ramp: AppearanceRamp | null;
}

async function drawDots(
  { uri, width, height, levels, ramp }: Dots,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const image = await Image.loadAsync(uri);
  signal.throwIfAborted();
  // An image reference measures in its own points; the manipulator's crop is
  // in the pixels of the picture it holds.
  const source = await ImageManipulator.manipulate(image).renderAsync();
  signal.throwIfAborted();
  const cover = Math.min(source.width / width, source.height / height);
  const crop = {
    width: Math.max(1, Math.floor(width * cover)),
    height: Math.max(1, Math.floor(height * cover)),
  };
  const small = await ImageManipulator.manipulate(source)
    .crop({
      ...crop,
      originX: Math.floor((source.width - crop.width) / 2),
      originY: Math.floor((source.height - crop.height) / 2),
    })
    .resize({ width, height })
    .renderAsync();
  const saved = new File(
    (await small.saveAsync({ format: SaveFormat.PNG })).uri,
  );
  try {
    signal.throwIfAborted();
    const pixels = decodePng(await saved.bytes());
    await yieldImageWork(signal);
    if (ramp === null) ditherRowsPerChannel(pixels, levels);
    else ditherRows(pixels, levels, ramp);
    await yieldImageWork(signal);
    return await encodeEnlargedPng(pixels, DOT_PIXELS, () =>
      yieldImageWork(signal),
    );
  } finally {
    if (saved.exists) saved.delete();
  }
}

type Dotted =
  | { readonly kind: "drawing" }
  | { readonly kind: "drawn"; readonly uri: string }
  | { readonly kind: "failed" };

/**
 * The image repainted as a pattern of dots at the size it is shown. The last
 * finished picture stays up while a new strength or size is being drawn, and
 * nothing is drawn while `showing` is false.
 */
export function useDots(
  uri: string,
  intensity: number,
  tinted: boolean,
  size: Pick<LayoutRectangle, "width" | "height"> | null,
  surface: Surface,
  showing: boolean,
): Dotted {
  const { colors } = useAppearance();
  const width = size === null ? 0 : Math.round(size.width / CELL);
  const height = size === null ? 0 : Math.round(size.height / CELL);
  const levels = 2 + Math.round((1 - intensity) * 8);
  const tint = tinted ? `${colors.background}${colors.primary}` : "";
  const name = `${surface}-${pictureName(uri, width, height, levels, tint)}`;
  const [shown, setShown] = useState<Dotted>(() => {
    const ready = finished(name);
    return ready === null ? { kind: "drawing" } : { kind: "drawn", uri: ready };
  });
  useEffect(() => {
    if (!showing || width === 0 || height === 0) return;
    const ready = finished(name);
    if (ready !== null) {
      setShown({ kind: "drawn", uri: ready });
      return;
    }
    const pass = new AbortController();
    const timer = setTimeout(() => {
      const ramp =
        tint === "" ? null : accentRamp(tint.slice(0, 7), tint.slice(7));
      drawDots({ uri, width, height, levels, ramp }, pass.signal)
        .then((bytes) => {
          if (!pass.signal.aborted)
            setShown({ kind: "drawn", uri: keep(surface, name, bytes) });
        })
        .catch(() => {
          if (!pass.signal.aborted)
            setShown((last) =>
              last.kind === "drawn" ? last : { kind: "failed" },
            );
        });
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      pass.abort();
    };
  }, [showing, surface, name, uri, width, height, levels, tint]);
  return shown;
}
