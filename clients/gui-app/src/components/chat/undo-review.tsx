export function UndoWarning(props: {
  readonly paths: readonly string[];
  readonly failed: boolean;
  readonly markRows: boolean;
}) {
  if (props.failed)
    return <p role="alert">Couldn’t check the files. Try again.</p>;
  const count = props.paths.length;
  if (count === 0) return null;
  return (
    <div
      className="mt-0 border-t pt-4 text-ui-sm font-medium"
      aria-live="polite"
    >
      <p>
        {count === 1
          ? "1 file changed after the agent’s last edit."
          : String(count) + " files changed after the agent’s last edit."}
      </p>
      {props.markRows ? null : (
        <ul
          aria-label="Files with later changes"
          className="mt-2.5 mb-3 max-h-[35dvh] overflow-y-auto rounded-lg bg-foreground/3.5 px-3 py-1.5"
        >
          {props.paths.map((file) => (
            <li
              key={file}
              className="py-1.25 font-mono text-code leading-5 wrap-anywhere"
            >
              {file}
            </li>
          ))}
        </ul>
      )}
      <p className="text-destructive">These later changes will be lost.</p>
    </div>
  );
}
