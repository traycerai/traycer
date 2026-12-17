import type { ReactNode } from "react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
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

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root was not found");
createRoot(root).render(<TriggerProposalCardFixture />);
