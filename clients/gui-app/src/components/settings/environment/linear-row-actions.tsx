import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Check } from "lucide-react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { LinearNeed } from "@traycer/protocol/environment/linear-standing";
import type { Offer } from "@/components/chat/segments/answer-offer";
import { OfferedButton } from "@/components/chat/segments/offered-button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  LINK_COPY_FAILED,
  useLinearAdminLinkCreate,
  useLinearAdminWaitEnd,
} from "@/hooks/environment/use-linear-connector-writes";
import type { ConnectorServicesFencedRead } from "@/hooks/environment/use-connector-services";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useOpenLink } from "@/lib/links/open-link";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";
import { newBotMessage } from "@/lib/new-bot-message";
import { connectorShownAccount } from "./connector-selection";
import { openNewBot } from "@/lib/open-new-bot";
import { ATTEMPT_LOOKS, type AttemptLook } from "./attempt-look";
import {
  useCanEditConfigurationNow,
  useConfigurationIsPersonal,
} from "./configuration-source";
import {
  endsAdminWait,
  showsNoBots,
  type ConnectorListing,
} from "./connector-list-model";
import type { ConnectorListPage } from "./connector-settled-row";

type AdminNeed = Extract<LinearNeed, { kind: "admin" }>;

/**
 * What Linear's row offers beside its menu, for who may change connectors.
 * Nothing for any other service.
 */
export function LinearActions(props: {
  readonly listing: ConnectorListing;
  readonly need: LinearNeed | null;
  readonly page: ConnectorListPage;
  /** A write of the page's or of the row's own holds the buttons. */
  readonly held: boolean;
}): ReactNode {
  const { listing, need, page } = props;
  const { service } = listing;
  const personal = useConfigurationIsPersonal();
  const mayEdit = useCanEditConfigurationNow();
  if (
    !page.canEdit ||
    service?.catalogueId !== "linear" ||
    page.environmentId === null
  )
    return null;
  if (need === null)
    return showsNoBots(listing, page.usage) ? (
      <NewBotButton workspace={connectorShownAccount(service)} />
    ) : null;
  switch (need.kind) {
    case "admin":
      return (
        <LinearAdminActions
          look="row"
          need={need}
          service={service}
          environmentId={page.environmentId}
          personal={personal}
          mayEdit={mayEdit}
          held={props.held}
          read={page.rows.read}
          onIssue={(line) =>
            page.onIssue(line === null ? null : { kind: "refused", line })
          }
        />
      );
    case "teams":
      return need.url === null ? null : (
        <OpenLinearButton look="row" url={need.url} />
      );
    case "approval":
      return null;
  }
}

function NewBotButton({
  workspace,
}: {
  readonly workspace: string | null;
}): ReactNode {
  const navigate = useNavigate();
  return (
    <Button
      data-connector-add=""
      type="button"
      variant="outline"
      onClick={() => openNewBot(navigate, newBotMessage("linear", workspace))}
    >
      {COPY.newBot}
    </Button>
  );
}

/** Opens Linear's page of the workspace's apps, where the app gets its teams. */
export function OpenLinearButton(props: {
  readonly look: AttemptLook;
  readonly url: string;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      variant="outline"
      {...ATTEMPT_LOOKS[props.look]}
      onClick={(event) => void openLink(props.url, "account", event)}
    >
      {COPY.openLinear}
      <ArrowUpRight aria-hidden />
    </Button>
  );
}

/** Copies a link for a Linear admin, or stops waiting for one. */
export function LinearAdminActions(props: {
  readonly look: AttemptLook;
  readonly need: AdminNeed;
  readonly service: EnvironmentConnectorSummary;
  readonly environmentId: string;
  readonly personal: boolean;
  /** Whether the person may change connectors when asked, false once unmounted. */
  readonly mayEdit: () => boolean;
  /** Another write holds the buttons. */
  readonly held: boolean;
  /** The read `service` was drawn from. */
  readonly read: ConnectorServicesFencedRead | null;
  /** Why a press did nothing, and null at the start of the next. */
  readonly onIssue: (line: string | null) => void;
}): ReactNode {
  const { need, onIssue } = props;
  const look = ATTEMPT_LOOKS[props.look];
  const slot = useWriteSlot<"copy" | "cancel">();
  const link = useLinearAdminLinkCreate();
  const wait = useLinearAdminWaitEnd();
  const { copied, copyWith } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: () => onIssue(LINK_COPY_FAILED),
  });
  const write = {
    environmentId: props.environmentId,
    actionSnapshot: props.service.actionSnapshot,
    read: props.read,
    viewCurrent: props.mayEdit,
  };
  const inert = props.held || slot.holder !== null;
  const copyLink = (): void => {
    const release = slot.take("copy");
    if (release === null) return;
    onIssue(null);
    const url = Promise.withResolvers<string>();
    // The clipboard takes it only from the press itself, before the answer.
    copyWith(() => writeClipboardTextWhenReady(url.promise));
    void link
      .mutateAsync({ ...write, deliver: url.resolve })
      .catch(url.reject)
      .finally(release);
  };
  const cancel = (): void => {
    const release = slot.take("cancel");
    if (release === null) return;
    onIssue(null);
    void wait
      .mutateAsync(write)
      .catch(() => onIssue(COPY.cancelFailed))
      .finally(release);
  };
  const label = need.asked === null ? COPY.copyAdminLink : "Copy link again";
  const copies = need.asked === null || need.asked.mine;
  const ends = endsAdminWait(need, props.personal) && copies;
  // A card changes while it is read, so each button keeps its place there.
  const keepsPlaces = props.look === "card";
  const offer = (offered: boolean): Offer => (offered ? "ready" : "gone");
  return (
    <>
      {copies || keepsPlaces ? (
        <OfferedButton
          offer={offer(copies)}
          variant={need.asked === null ? "default" : "outline"}
          {...look}
          disabled={inert}
          onClick={copyLink}
        >
          {copied ? <Check aria-hidden /> : null}
          {copied ? COPY.copied : label}
          {slot.holder === "copy" && !copied ? <MutedAgentSpinner /> : null}
        </OfferedButton>
      ) : null}
      {ends || keepsPlaces ? (
        <OfferedButton
          offer={offer(ends)}
          variant="ghost"
          {...look}
          disabled={inert}
          onClick={cancel}
        >
          {COPY.cancel}
          {slot.holder === "cancel" ? <MutedAgentSpinner /> : null}
        </OfferedButton>
      ) : null}
    </>
  );
}
