import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import type { ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { returnActions, type ReturnView } from "./connector-return-broker";

/** The choice a connection stops for: a Jira site, or a GitHub account. */
export function ConnectorReturnPicker({
  view,
}: {
  readonly view: ReturnView;
}): ReactNode {
  const { state } = view;
  const actions = returnActions(view);
  if (state.kind !== "sites" && state.kind !== "choose-github") return null;
  return (
    <>
      {state.kind === "choose-github" ? (
        <>
          <h4 className="w-full font-medium">{GITHUB_ACCOUNT_COPY.choose}</h4>
          {state.candidates.map(({ installationId, accountLogin }) => (
            <Button
              key={installationId}
              type="button"
              size="sm"
              variant="outline"
              disabled={view.busy}
              onClick={() => actions.submit({ kind: "github", installationId })}
            >
              {accountLogin}
            </Button>
          ))}
          {state.allowAnother ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={view.busy}
              onClick={() => actions.submit({ kind: "github-another" })}
            >
              {GITHUB_ACCOUNT_COPY.another}
            </Button>
          ) : null}
        </>
      ) : (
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
        </>
      )}
      {view.busy ? <MutedAgentSpinner /> : null}
      <Button type="button" size="sm" variant="ghost" onClick={actions.cancel}>
        Cancel
      </Button>
    </>
  );
}
