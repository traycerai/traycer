import { FileXIcon } from "lucide-react";

interface MissingFilePlaceholderProps {
  readonly fileName: string;
}

/**
 * A missing file has no type or external target for BinaryPlaceholder.
 * The tile rechecks on focus, so it needs no retry button.
 */
export function MissingFilePlaceholder(props: MissingFilePlaceholderProps) {
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-4 p-8 text-center">
      <FileXIcon className="size-12 text-muted-foreground" />
      <h3 className="text-base font-semibold">File not found</h3>
      <p className="text-sm text-muted-foreground">{props.fileName}</p>
      <p className="text-xs text-muted-foreground">
        It may have been moved, renamed or deleted.
      </p>
    </div>
  );
}
