import type { ReactNode } from "react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { ConnectorProposalCard } from "@/components/chat/segments/connector-proposal-card";
import { InterviewQuestionPager } from "@/components/chat/segments/interview-visuals";
import {
  RequestShell,
  type RequestKindLabel,
} from "@/components/chat/segments/request-shell";
import { TriggerProposalCard } from "@/components/chat/segments/trigger-proposal-card";
import { Button } from "@/components/ui/button";
import "@/index.css";

const PROPOSAL: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: { state: "connected", installKeys: ["sentry-install-a"] },
  dismissed: false,
};

export function TriggerProposalCardFixture() {
  const [connected, setConnected] = useState(false);
  const [added, setAdded] = useState(false);
  let actions: ReactNode;
  if (added) {
    actions = (
      <Button type="button" size="sm" variant="outline">
        Manage
      </Button>
    );
  } else if (connected) {
    actions = (
      <>
        <Button type="button" size="sm" variant="ghost">
          Not now
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() => setAdded(true)}
        >
          Allow
        </Button>
      </>
    );
  } else {
    actions = (
      <>
        <Button type="button" size="sm" variant="ghost">
          Not now
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          onClick={() => setConnected(true)}
        >
          Connect
        </Button>
      </>
    );
  }

  return (
    <main className="min-h-screen bg-background p-4 text-foreground sm:p-6">
      <div
        data-testid="trigger-proposal-layout"
        className="mx-auto w-full max-w-3xl"
      >
        <TriggerProposalCard
          proposal={PROPOSAL}
          eventLabel="Issue created"
          status={added ? "Trigger added" : null}
          disconnected={!connected}
          actions={actions}
        />
      </div>
    </main>
  );
}

const CONNECTOR = {
  name: "Sentry",
  readOnly: false,
  environmentLabel: undefined,
  returnControls: null,
  waiting: false,
  workspace: null,
  connected: false,
  dismissed: false,
  showConnect: true,
  connectDisabled: false,
  dismissDisabled: false,
  onConnect: () => undefined,
  onDismiss: () => undefined,
} as const;

function PendingRequestsFixture() {
  const kinds: readonly RequestKindLabel[] = [
    "Permission",
    "Question",
    "Secret",
    "Trigger",
  ];
  const askedAt = new Date().setHours(0, 1, 0, 0);
  const priorYear = new Date(2025, 8, 18, 0, 1).getTime();
  return (
    // Transcript widths with the sidebar open on a phone and a split tablet.
    <main className="ml-auto flex w-[234px] flex-col gap-2 px-[15px] md:w-[141px]">
      {kinds.map((kind) => (
        <RequestShell
          key={kind}
          label={kind}
          kind={kind}
          askedAt={kind === "Question" ? priorYear : askedAt}
          aside={
            kind === "Question" ? (
              <InterviewQuestionPager
                current={2}
                total={3}
                disabled={false}
                onPrevious={() => undefined}
                onNext={() => undefined}
              />
            ) : null
          }
          footer={null}
          settled={null}
        >
          {kind}
        </RequestShell>
      ))}
      <ConnectorProposalCard
        {...CONNECTOR}
        renderRequest={({ kind, body, footer }) => (
          <RequestShell
            label="Proposed connector"
            kind={kind}
            askedAt={askedAt}
            aside={null}
            footer={footer}
            settled={null}
          >
            {body}
          </RequestShell>
        )}
      />
      <ConnectorProposalCard {...CONNECTOR} renderRequest={undefined} />
    </main>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root was not found");
createRoot(root).render(
  new URLSearchParams(window.location.search).has("pending-requests") ? (
    <PendingRequestsFixture />
  ) : (
    <TriggerProposalCardFixture />
  ),
);
