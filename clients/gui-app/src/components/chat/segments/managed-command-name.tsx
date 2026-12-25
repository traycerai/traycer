/** A background command's name in its card. Find leaves out the app's words before it. */
export function ManagedCommandName(props: {
  /** `managedCommandTitle`: the app's words, then the description. */
  readonly title: string;
  readonly description: string;
  readonly findUnitId: string | null;
}) {
  const { findUnitId, title } = props;
  const description = props.description.trim();
  return (
    <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground/85">
      {title.slice(0, title.length - description.length)}
      <span data-chat-find-unit={findUnitId ?? undefined}>{description}</span>
    </span>
  );
}
