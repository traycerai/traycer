import type { ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { returnActions, type ReturnView } from "./connector-return-broker";

/** The Jira site a connection stops for. */
export function ConnectorReturnPicker({
  view,
}: {
  readonly view: ReturnView;
}): ReactNode {
  const { state } = view;
  const actions = returnActions(view);
  if (state.kind !== "sites") return null;
  return (
    <>
      <span className="w-full font-medium">Choose a Jira site</span>
      {state.sites.map((site) => (
        <Button
          key={site.cloudId}
          type="button"
          size="sm"
          variant="outline"
          disabled={view.busy}
          onClick={() =>
            actions.submit({ kind: "jira", cloudId: site.cloudId })
          }
        >
          {site.name}
        </Button>
      ))}
      {view.busy ? <MutedAgentSpinner /> : null}
      <Button type="button" size="sm" variant="ghost" onClick={actions.cancel}>
        Cancel
      </Button>
    </>
  );
}
