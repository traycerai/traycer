import type { ReactNode } from "react";
import { Check } from "lucide-react";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorShortName,
} from "@traycer/protocol/environment/connector-list";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { RENEW_APPROVAL_FAILED } from "@/hooks/environment/use-renew-connector-approval";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";
import {
  noteApprovalMessageCopied,
  type ConnectorApprovalWait,
} from "./connector-approval";
import { ATTEMPT_LOOKS, type AttemptLook } from "./attempt-look";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import {
  connectorBots,
  listedBots,
  type ConnectorListing,
} from "./connector-list-model";
import {
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
} from "./connector-list-row";
import type { ConnectorListPage } from "./connector-settled-row";
import {
  connectorApprovalLine,
  useConnectorApproval,
} from "./use-connector-approval";
import { useLastUsage, useRowPanel } from "./use-row-panel";

/**
 * A connector's row while its service's own admin has to approve it. A
 * teammate of the person who asked sees how it stands and can only cancel it.
 */
export function ConnectorApprovalRow(props: {
  readonly listing: ConnectorListing;
  readonly page: ConnectorListPage;
  readonly wait: ConnectorApprovalWait;
}): ReactNode {
  const { listing, page, wait } = props;
  const { name, catalogueId, service } = listing;
  const { phase, approval, renewal } = useConnectorApproval(
    wait,
    page.environmentId,
  );
  const usedBy = connectorBots(service, useLastUsage(page.usage));
  const [open, setOpen] = useRowPanel(usedBy);
  const listed = open === "bots" ? listedBots(usedBy) : null;
  const { tone, line } = connectorApprovalLine(
    phase,
    connectorShortName(catalogueId, name),
    wait.place,
  );
  const cancelling = page.disconnectingKey === listing.key;
  const asked = page.canEdit && approval?.yours === true;
  return (
    <>
      <ConnectorRowHead
        name={name}
        catalogueId={catalogueId}
        wraps
        status={
          <ConnectorStatus name={name} tone={tone} line={line}>
            {null}
          </ConnectorStatus>
        }
        actions={
          <>
            <ConnectorBotsButton
              usedBy={usedBy}
              whenNone={null}
              expanded={open === "bots"}
              onToggle={() => setOpen(open === "bots" ? null : "bots")}
            />
            {asked && phase !== "approved" ? (
              <CopyApprovalMessage
                look="row"
                message={wait.message}
                url={approval.url}
                endsAt={approval.endsAt}
                ended={phase === "link-ended"}
                onRenew={async () => (await renewal.mutateAsync()).url}
                onRenewFailed={() =>
                  page.onIssue({ kind: "refused", line: RENEW_APPROVAL_FAILED })
                }
                onCopied={() => {
                  if (page.environmentId !== null && catalogueId !== null)
                    noteApprovalMessageCopied(page.environmentId, catalogueId);
                }}
              />
            ) : null}
            {asked && phase === "approved" ? (
              <Button
                type="button"
                disabled={page.held || listing.blocked}
                onClick={(event) => page.onPress(listing, event.currentTarget)}
              >
                {COPY.connect}
              </Button>
            ) : null}
            {page.canEdit && service !== undefined ? (
              <Button
                type="button"
                variant="ghost"
                disabled={page.held}
                onClick={() => page.onCancelApproval(service.catalogueId, wait)}
              >
                {COPY.cancel}
                {cancelling ? <MutedAgentSpinner /> : null}
              </Button>
            ) : null}
          </>
        }
      />
      {listed === null ? null : (
        <ConnectorRowPanel>
          <ConnectorBotList
            usedBy={listed}
            catalogueId={catalogueId}
            canEdit={false}
            adding={null}
          />
        </ConnectorRowPanel>
      )}
    </>
  );
}

/** Copies what the admin gets, with a new link where the last one has ended. */
export function CopyApprovalMessage(props: {
  readonly look: AttemptLook;
  readonly message: (url: string | null) => string;
  readonly url: string | null;
  readonly endsAt: string | null;
  readonly ended: boolean;
  readonly onRenew: () => Promise<string | null>;
  readonly onRenewFailed: () => void;
  /** The message is on the clipboard. */
  readonly onCopied: (() => void) | null;
}): ReactNode {
  const { message, ended, endsAt } = props;
  const { take, holder } = useWriteSlot<"renew">();
  const { copied, copy, copyWith } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: props.onCopied,
    onError: null,
  });
  const copyNew = (): void => {
    const release = take("renew");
    if (release === null) return;
    const text = props.onRenew().then(message);
    void text.catch(props.onRenewFailed).finally(release);
    copyWith(() => writeClipboardTextWhenReady(text));
  };
  const press = (): void => {
    // A computer that slept past the end can show the old link a little longer.
    const over = endsAt !== null && Date.parse(endsAt) <= Date.now();
    if (ended || over) copyNew();
    else copy(message(props.url));
  };
  return (
    <Button
      type="button"
      variant="outline"
      {...ATTEMPT_LOOKS[props.look]}
      disabled={holder !== null}
      onClick={press}
    >
      {copied ? <Check aria-hidden /> : null}
      {copyLabel(copied, ended)}
      {holder !== null ? <MutedAgentSpinner /> : null}
    </Button>
  );
}

function copyLabel(copied: boolean, ended: boolean): string {
  if (copied) return COPY.copied;
  return ended ? COPY.copyNewMessage : COPY.copyMessage;
}
