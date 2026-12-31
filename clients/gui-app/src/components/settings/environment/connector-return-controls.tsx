import type { ReactNode } from "react";
import { connectorShortName } from "@traycer/protocol/environment/connector-list";
import { Button } from "@/components/ui/button";
import {
  AttemptActions,
  AttemptPanel,
  AttemptStatus,
} from "./connector-attempt";
import { ConnectorLine } from "./connector-list-row";
import {
  returnActions,
  returnView,
  type ReturnView,
} from "./connector-return-broker";
import { useAttempt } from "./use-attempt";

export function ConnectorReturnCancel({
  view,
  label,
  isViewAllowed,
}: {
  readonly view: ReturnView;
  readonly label: string;
  readonly isViewAllowed: () => boolean;
}): ReactNode {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      onClick={() => {
        if (isViewAllowed() && returnView(view.key) === view)
          returnActions(view).cancel();
      }}
    >
      {label}
    </Button>
  );
}

/** An attempt to connect, open or failed, outside the Connectors list. */
export function ConnectorReturnControls({
  view,
}: {
  readonly view: ReturnView;
}): ReactNode {
  const attempt = useAttempt(
    view,
    connectorShortName(view.catalogueId, view.name),
  );
  if (attempt === null)
    return view.line === null ? null : (
      <span role="alert" data-find-skip="">
        <ConnectorLine tone="failed">{view.line}</ConnectorLine>
      </span>
    );
  const status = (
    <span
      role={attempt.status.tone === "failed" ? "alert" : "status"}
      className="min-w-0 flex-auto @max-md:basis-full"
    >
      <AttemptStatus attempt={attempt} title={view.name} />
    </span>
  );
  return (
    <div
      className="flex min-w-0 max-w-full flex-col gap-3 text-ui-sm"
      data-find-skip=""
    >
      {attempt.entering ? (
        status
      ) : (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          {status}
          <AttemptActions
            onCopyRequest={null}
            view={view}
            look="card"
            onEnterCode={attempt.enterCode}
          />
        </div>
      )}
      <AttemptPanel attempt={attempt} look="card" />
    </div>
  );
}
