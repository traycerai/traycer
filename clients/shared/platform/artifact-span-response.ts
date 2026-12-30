import {
  ARTIFACT_OBJECT_SPAN_BYTES,
  isSandboxArtifactRepresentationId,
  type SandboxArtifactSpan,
} from "./sandbox-artifacts";

interface ArtifactSpanResponseOptions {
  readonly request: Request;
  /** One bounded read of the requested file. It settles when `signal` aborts. */
  readonly requestSpan: (
    offset: number,
    length: number,
    signal: AbortSignal,
  ) => Promise<SandboxArtifactSpan>;
  readonly headersFor: (mediaType: string) => Headers;
}

export function artifactErrorResponse(
  status: number,
  reason: string,
  headersFor: (mediaType: string) => Headers,
): Response {
  return new Response(reason.slice(0, 256), {
    status,
    headers: headersFor("text/plain; charset=utf-8"),
  });
}

/**
 * Answers one request for an artifact's file out of bounded reads, for every
 * shell that serves artifacts through a `Request` and a `Response`.
 */
export async function artifactSpanResponse(
  options: ArtifactSpanResponseOptions,
): Promise<Response> {
  const { request, requestSpan, headersFor } = options;
  const range = request.headers.get("Range");
  let offset = 0;
  // The last byte the caller asked for; `null` is "to the end of the file".
  let last: number | null = null;
  if (range !== null) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (match === null)
      return artifactErrorResponse(416, "Invalid artifact range", headersFor);
    offset = Number(match[1]);
    last = match[2] === "" ? null : Number(match[2]);
    if (
      !Number.isSafeInteger(offset) ||
      (last !== null && (!Number.isSafeInteger(last) || last < offset))
    )
      return artifactErrorResponse(416, "Invalid artifact range", headersFor);
  }
  const cancellation = new AbortController();
  const signal = AbortSignal.any([request.signal, cancellation.signal]);
  const spanLength = (position: number): number =>
    last === null
      ? ARTIFACT_OBJECT_SPAN_BYTES
      : Math.min(ARTIFACT_OBJECT_SPAN_BYTES, last - position + 1);
  const first = await requestSpan(offset, spanLength(offset), signal);
  if (first.kind === "unavailable")
    return artifactErrorResponse(first.status, first.reason, headersFor);
  if (range !== null && offset >= first.totalBytes) {
    const response = artifactErrorResponse(
      416,
      "Artifact range outside file",
      headersFor,
    );
    response.headers.set("Content-Range", `bytes */${first.totalBytes}`);
    return response;
  }
  if (!validSpan(first, offset, spanLength(offset)))
    return artifactErrorResponse(503, "Invalid artifact span", headersFor);
  const { totalBytes, mediaType, representationId } = first;
  // A range reply covers everything asked for, span by span: the media
  // loader opens a recording with `bytes=N-` and treats a 206 that stops
  // short of the file's end as a failed source, not as an invitation to ask
  // for the rest.
  const end = Math.min(last ?? totalBytes - 1, totalBytes - 1);
  const headers = headersFor(mediaType);
  headers.set("Content-Length", String(end - offset + 1));
  if (range !== null)
    headers.set("Content-Range", `bytes ${offset}-${end}/${totalBytes}`);
  let buffered: Uint8Array | null = first.bytes;
  let position = offset;
  const body = new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        if (buffered !== null) {
          const bytes = buffered;
          buffered = null;
          position += bytes.byteLength;
          if (bytes.byteLength > 0) controller.enqueue(bytes);
        } else if (position <= end) {
          const length = spanLength(position);
          const next = await requestSpan(position, length, signal);
          if (
            next.kind !== "bytes" ||
            next.totalBytes !== totalBytes ||
            next.mediaType !== mediaType ||
            next.representationId !== representationId ||
            !validSpan(next, position, length)
          ) {
            // Headers have already left; an interrupted stream must fail, never look complete.
            controller.error(new Error("Artifact stream unavailable"));
            return;
          }
          position += next.bytes.byteLength;
          controller.enqueue(next.bytes);
        }
        if (position > end) controller.close();
      },
      cancel: () => cancellation.abort(),
    },
    { highWaterMark: 0 },
  );
  return new Response(body, { status: range === null ? 200 : 206, headers });
}

function validSpan(
  span: Extract<SandboxArtifactSpan, { kind: "bytes" }>,
  offset: number,
  length: number,
): boolean {
  return (
    isSandboxArtifactRepresentationId(span.representationId) &&
    span.offset === offset &&
    Number.isSafeInteger(span.totalBytes) &&
    span.totalBytes >= offset &&
    span.bytes.byteLength === Math.min(length, span.totalBytes - offset)
  );
}
