/**
 * Shared image-attachment guard rules for report-issue image ingest (ticket
 * 08 / tech-plan T5). Both the renderer's attach-time checks
 * (`use-report-issue-attachments.ts`) and Electron main's authoritative
 * revalidation (`support-ipc.ts`) import from here, so the two enforcement
 * points can never drift apart.
 *
 * The magic-byte patterns below are copied from `matchesImageMagicBytes` in
 * `traycer-host/src/harnesses/runtime-image-attachments.ts` (INTERNAL repo)
 * rather than imported across the repo boundary - this module ships in the
 * OSS `traycer/` submodule, which cannot depend on the internal host, and the
 * internal host cannot depend on this OSS package either. Keep the two sets
 * of patterns in sync by hand; `runtime-image-attachments.ts` carries the
 * matching provenance comment pointing back here.
 */

export type ReportAttachmentMediaType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp";

export const MAX_REPORT_IMAGES = 3;

// Matches the composer's per-image cap (`use-composer-paste.ts`'s
// `MAX_IMAGE_BYTES`) - same 5 MiB rule. Duplicated rather than imported:
// that module is gui-app-only (tiptap-coupled insertion), while this needs
// to be reachable from Electron main too.
export const MAX_REPORT_IMAGE_BYTES = 5 * 1024 * 1024;

// Matches the composer's read timeout (`use-composer-paste.ts`'s
// `IMAGE_READ_TIMEOUT_MS`).
export const REPORT_IMAGE_READ_TIMEOUT_MS = 15_000;

// Matches `support.ts`'s per-log-tail cap (`LOG_ATTACHMENT_MAX_BYTES`, which
// imports this constant rather than redefining it - see that file).
export const REPORT_LOG_TAIL_MAX_BYTES = 512_000;

/**
 * Reserve full tails for `desktop.log`, `host.log` (`local-host.log` on the
 * wire), `browser-telemetry.jsonl` and `browser-trace.jsonl`. Consent may
 * change on retry and a missing trace can appear before submission.
 */
export const MAX_REPORT_LOG_ATTACHMENTS = 4;

/**
 * The log tails of the person's other connected computers ride in a report
 * beside the four above. Each is what that computer's own
 * `diagnostics.logs.tail` returns, which every host release caps at 500 lines
 * and 64 KiB, so the per-computer bound here is that cap restated, and the
 * count is what keeps the total a closed number.
 */
export const MAX_REPORT_OTHER_HOST_LOGS = 16;
export const REPORT_OTHER_HOST_LOG_TAIL_LINES = 500;
export const REPORT_OTHER_HOST_LOG_MAX_BYTES = 64 * 1024;
/**
 * The most text one computer's tail may hold before it is scrubbed: a host
 * reads at most 128 KiB of its log to answer. The dialog trims a longer answer
 * to this and Electron main refuses one, so the scrub never runs over text of
 * unbounded length.
 */
export const REPORT_OTHER_HOST_LOG_MAX_RAW_CHARS = 128 * 1024;
export const REPORT_OTHER_HOST_VERSION_MAX_CHARS = 64;

/**
 * Three 5 MiB images, four 512 KB logs and sixteen 64 KiB remote tails
 * total about 18 MiB. Allow about 2 MiB for Sentry envelope overhead.
 * Check at attach time and again in Electron main, never silently at flush.
 * `support-report-size-guard.ts` can add `report-text.txt` at send time
 * outside this budget, capped at 4 MiB. The combined 24 MiB budget stays
 * below Relay's default 200 MiB envelope and attachment limits.
 */
export const TOTAL_ATTACHMENT_BUDGET_BYTES = 20 * 1024 * 1024;

export function reportImageMediaTypeForMimeType(
  mimeType: string,
): ReportAttachmentMediaType | null {
  switch (mimeType.toLowerCase()) {
    case "image/png":
      return "image/png";
    case "image/jpeg":
    case "image/jpg":
      return "image/jpeg";
    case "image/gif":
      return "image/gif";
    case "image/webp":
      return "image/webp";
    default:
      return null;
  }
}

/**
 * Pass the total image bytes and reserve local logs at their cap (use
 * {@link MAX_REPORT_LOG_ATTACHMENTS} for all four). Reserve all remote
 * tails too because the connected computers are unknown at attach time.
 */
export function reportImagesExceedBudget(
  imageBytesTotal: number,
  attachedLogCount: number,
): boolean {
  return (
    imageBytesTotal +
      attachedLogCount * REPORT_LOG_TAIL_MAX_BYTES +
      MAX_REPORT_OTHER_HOST_LOGS * REPORT_OTHER_HOST_LOG_MAX_BYTES >
    TOTAL_ATTACHMENT_BUDGET_BYTES
  );
}

/** The longest signature check needs the first 12 decoded bytes (WebP). */
export function matchesReportImageMagicBytes(
  bytes: Uint8Array,
  mediaType: ReportAttachmentMediaType,
): boolean {
  if (bytes.length < 4) return false;
  switch (mediaType) {
    case "image/png":
      // 89 50 4E 47
      return (
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47
      );
    case "image/jpeg":
      // FF D8 FF
      return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/gif":
      // 47 49 46 38
      return (
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38
      );
    case "image/webp":
      if (bytes.length < 12) return false;
      return (
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
      );
  }
}
