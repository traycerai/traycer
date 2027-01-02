import type { ReactNode } from "react";
import { plural } from "@/lib/task-move/task-move-dependencies";
import { listWords } from "@/lib/task-move/task-move-overview";
import { sandboxSetupUsualWords } from "./sandbox-setup-image-status";
import type { SandboxSetupSaveFacts } from "./use-sandbox-setup-save-facts";

/** What Save sets off, for the sandboxes to come and for those running now. */
export function SandboxSetupOnSave(props: {
  readonly facts: SandboxSetupSaveFacts;
}) {
  const { facts } = props;
  return (
    <div className="flex min-w-0 gap-x-2 gap-y-0.5 border-t border-border/40 pt-2 @max-md:flex-col">
      <span className="w-16 shrink-0 text-muted-foreground">On save</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-ui-xs text-muted-foreground wrap-anywhere">
        {facts.os === "macos" ? (
          <p>
            <Lead>New macOS sandboxes</Lead> run this script when they are
            created. Saving is free.
          </p>
        ) : (
          <p>
            <Lead>New sandboxes</Lead> start with this setup once its image is
            built
            {facts.usual === null
              ? "."
              : `: ${sandboxSetupUsualWords(facts.usual)}.`}
          </p>
        )}
        {facts.running === 0 ? null : (
          <p>
            <Lead>
              Running sandboxes
              {facts.running === null ? null : ` (${facts.running})`}
            </Lead>{" "}
            {facts.os === "macos" ? (
              "run the script now if it changed. New terminals get the new tools; open ones keep theirs."
            ) : (
              <>
                {runningEffect(facts)}
                {facts.packages ? packagesEffect(facts) : null}
              </>
            )}
          </p>
        )}
      </div>
    </div>
  );
}

function Lead(props: { readonly children: ReactNode }) {
  return <span className="font-medium text-foreground">{props.children}</span>;
}

function runningEffect({ changes, writtenOn }: SandboxSetupSaveFacts): string {
  switch (changes.kind) {
    case "adds":
      return changes.count === 0
        ? "keep the tools they have."
        : `get ${plural(changes.count, "more tool", "more tools")} when it is ready. Nothing already on them changes.`;
    case "replaces": {
      const from = writtenOn
        ? `, ${writtenOn} from ${listWords(changes.tools.map(({ tool, from, to }) => `${tool} ${from} to ${to}`))}`
        : "";
      return `switch tools when it is ready${from}. Commands already running keep their versions.`;
    }
    case "unknown":
      return "use this setup's tools when it is ready.";
  }
}

/** The sandbox a proposal was written on got its OS packages while it was. */
function packagesEffect({ writtenOn, running }: SandboxSetupSaveFacts): string {
  if (writtenOn === null)
    return " They get the OS packages only when they are replaced by new ones.";
  return running === 1
    ? ""
    : " The other running sandboxes get the OS packages only when they are replaced by new ones.";
}
