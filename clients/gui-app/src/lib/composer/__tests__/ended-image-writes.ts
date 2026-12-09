import type { ImageBytes } from "@/lib/attachments/image-bytes";
import type {
  LandingImageRestore,
  LandingImageWrite,
} from "@/lib/composer/landing-image-store";

/**
 * `bytes` put through `write`, which then ends, as an operation that has put
 * them where they are rooted does; their hash. Typed only, so it serves the
 * store instance whichever module graph the test loaded.
 */
export async function putAndEnd(
  write: LandingImageWrite,
  bytes: ImageBytes,
): Promise<string> {
  try {
    return await write.put(bytes);
  } finally {
    write.end();
  }
}

/** As {@link putAndEnd}, for bytes `restore` stores under `hash`. */
export async function putAtHashAndEnd(
  restore: LandingImageRestore,
  hash: string,
  bytes: ImageBytes,
): Promise<boolean> {
  try {
    return await restore.putAtHash(hash, bytes);
  } finally {
    restore.end();
  }
}
