import { StartTruncatedText } from "@/components/ui/start-truncated-text";

/** The toast counts the rest; its "Show details" lists every one. */
const MOVED_PATHS_SHOWN = 3;

interface RestoreMovedPathsDescriptionProps {
  readonly filePaths: readonly string[];
}

/** The files an undo left alone because their paths lead to other files now. */
export function RestoreMovedPathsDescription(
  props: RestoreMovedPathsDescriptionProps,
) {
  const { filePaths } = props;
  const unlisted = filePaths.length - MOVED_PATHS_SHOWN;
  return (
    <>
      <span className="block">
        {filePaths.length === 1
          ? "Not undone: this path now leads to a different file than the one that was edited."
          : "Not undone: these paths now lead to different files than the ones that were edited."}
      </span>
      {filePaths.slice(0, MOVED_PATHS_SHOWN).map((filePath) => (
        <StartTruncatedText key={filePath} className="block">
          {filePath}
        </StartTruncatedText>
      ))}
      {unlisted > 0 ? <span className="block">and {unlisted} more</span> : null}
    </>
  );
}
