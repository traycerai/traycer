import { useCallback } from "react";

export const TEXT_PREVIEW_BYTES = 100_000;

export function FileTextPreview({
  text,
  truncated,
  scrollTop,
  onScrollTop,
}: {
  readonly text: string | null;
  readonly truncated: boolean;
  readonly scrollTop?: number | undefined;
  readonly onScrollTop?: ((top: number) => void) | undefined;
}) {
  const restore = useCallback(
    (element: HTMLDivElement | null) => {
      if (element && scrollTop !== undefined) element.scrollTop = scrollTop;
    },
    [scrollTop],
  );
  return (
    <div
      ref={restore}
      data-pane-read=""
      className="min-h-0 flex-1 overflow-auto p-4"
      onScroll={(event) => onScrollTop?.(event.currentTarget.scrollTop)}
    >
      {truncated ? (
        <p className="mb-2 text-sm text-muted-foreground">
          Preview truncated. Save for the full file.
        </p>
      ) : null}
      <pre
        data-artifact-file-text={text === null ? undefined : ""}
        className="whitespace-pre-wrap break-words text-sm"
      >
        {text === "" ? "Empty file" : (text ?? "Loading text…")}
      </pre>
    </div>
  );
}
