import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";
import type { UndoChanges } from "./use-undo-review";
import { useArtifactRowDisplay } from "./segments/use-artifact-row-display";

function PageTitle({
  artifact,
}: {
  readonly artifact: NonNullable<UndoChanges[number]["artifact"]>;
}) {
  const display = useArtifactRowDisplay({
    artifactId: artifact.artifactId,
    artifactKind: artifact.kind,
    fallbackTitle: artifact.title,
    operation: "edit",
  });
  return <>{display.title}</>;
}

export function UndoWarning(props: {
  readonly changes: UndoChanges;
  readonly markRows: boolean;
}) {
  const noun = chatNoun(useTileChatTitleKind());
  const count = props.changes.length;
  if (count === 0) return null;
  return (
    <div
      className="mt-0 border-t pt-4 text-ui-sm font-medium"
      aria-live="polite"
    >
      <p>
        {count} {count === 1 ? "file" : "files"} changed after the {noun}’s last
        edit.
      </p>
      {props.markRows ? null : (
        <ul
          aria-label="Files with later changes"
          className="mt-2.5 mb-3 max-h-[35dvh] overflow-y-auto rounded-lg bg-foreground/3.5 px-3 py-1.5"
        >
          {props.changes.map(({ filePath, artifact }) => (
            <li
              key={filePath}
              className="py-1.25 font-mono text-code leading-5 wrap-anywhere"
            >
              {artifact ? <PageTitle artifact={artifact} /> : filePath}
            </li>
          ))}
        </ul>
      )}
      <p className="text-destructive">These later changes will be lost.</p>
    </div>
  );
}

// Center the label and dots together without changing the button's width.
export function UndoConfirmLabel(props: {
  readonly busy: boolean;
  readonly testId: string;
  readonly children: string;
}) {
  if (!props.busy) return <>{props.children}</>;
  return (
    <span className="relative inline-flex translate-x-1.5 items-center">
      <AgentSpinningDots
        className="absolute end-full me-1 min-w-2 max-w-2"
        testId={props.testId}
        variant={undefined}
      />
      {props.children}
    </span>
  );
}
