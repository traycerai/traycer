import { File, FileMode } from "expo-file-system";
import {
  ImageManipulator,
  type ImageRef,
  SaveFormat,
} from "expo-image-manipulator";
import {
  PREPARED_IMAGE_MAX_BYTES,
  PREPARED_IMAGE_MAX_LONGEST_EDGE,
  PREPARED_IMAGE_SOURCE_CEILING,
} from "@/lib/composer/composer-image-preparation-session";
import {
  sniffImageMimeType,
  type CanonicalImageMimeType,
} from "@/lib/attachments/image-mime-signature";

export const IMAGE_TOO_LARGE = "Image too large even after resizing.";

export class ImageTooLarge extends Error {
  constructor() {
    super(IMAGE_TOO_LARGE);
  }
}

export interface PreparedImageFile {
  readonly file: File;
  readonly mimeType: CanonicalImageMimeType;
}

/**
 * One more than a message can carry, so a picture over the limit still reads as
 * over it. A photo at its full size takes 100 MB and more of memory.
 */
const DECODED = {
  maxWidth: PREPARED_IMAGE_MAX_LONGEST_EDGE + 1,
  maxHeight: PREPARED_IMAGE_MAX_LONGEST_EDGE + 1,
};
const QUALITIES = [0.92, 0.85, 0.78, 0.68];
const SCALES = [1, 0.75, 0.55];

async function sourceType(file: File): Promise<CanonicalImageMimeType | null> {
  const handle = file.open(FileMode.ReadOnly);
  try {
    return sniffImageMimeType(await handle.readBytes(32));
  } finally {
    handle.close();
  }
}

/**
 * Brings a picture within what a message can carry, as the desktop app does:
 * at most 2000 points on its longest edge and 3.75 MiB. A picture already
 * within both is sent as it is. Other formats, HEIC included, become JPEG.
 */
export async function prepareImage(source: File): Promise<PreparedImageFile> {
  const { size } = source;
  if (size > PREPARED_IMAGE_SOURCE_CEILING) throw new ImageTooLarge();
  const mimeType = await sourceType(source);
  const fits = size <= PREPARED_IMAGE_MAX_BYTES;
  // Encoding again would drop a GIF's animation.
  if (mimeType === "image/gif") {
    if (fits) return { file: source, mimeType };
    throw new ImageTooLarge();
  }
  const image = await ImageManipulator.manipulate(
    source.uri,
    DECODED,
  ).renderAsync();
  try {
    const longest = Math.max(image.width, image.height);
    if (fits && mimeType !== null && longest <= PREPARED_IMAGE_MAX_LONGEST_EDGE)
      return { file: source, mimeType };
    return await reduce(
      image,
      mimeType,
      Math.min(1, PREPARED_IMAGE_MAX_LONGEST_EDGE / longest),
    );
  } finally {
    image.release();
  }
}

/** Encodes smaller and smaller until a message can carry it. */
async function reduce(
  image: ImageRef,
  mimeType: CanonicalImageMimeType | null,
  bound: number,
): Promise<PreparedImageFile> {
  const encode = async (scale: number, format: SaveFormat, quality: number) => {
    const context = ImageManipulator.manipulate(image);
    if (scale < 1)
      context.resize({ width: Math.round(image.width * scale), height: null });
    const rendered = await context.renderAsync();
    let file: File;
    try {
      const saved = await rendered.saveAsync({ format, compress: quality });
      file = new File(saved.uri);
    } finally {
      rendered.release();
    }
    if (file.size <= PREPARED_IMAGE_MAX_BYTES) return file;
    file.delete();
    return null;
  };
  // PNG first for a PNG, which keeps its transparency.
  if (mimeType === "image/png") {
    const file = await encode(bound, SaveFormat.PNG, 1);
    if (file !== null) return { file, mimeType };
  }
  for (const scale of SCALES)
    for (const quality of QUALITIES) {
      const file = await encode(bound * scale, SaveFormat.JPEG, quality);
      if (file !== null) return { file, mimeType: "image/jpeg" };
    }
  throw new ImageTooLarge();
}
