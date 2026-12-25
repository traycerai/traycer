import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, Check } from "lucide-react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { LinearNeed } from "@traycer/protocol/environment/linear-standing";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  LINK_COPY_FAILED,
  useLinearAdminLinkCreate,
  useLinearAdminWaitEnd,
} from "@/hooks/environment/use-linear-connector-writes";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { useOpenLink } from "@/lib/links/open-link";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";
import { openNewBot } from "@/lib/open-new-bot";
import {
  useCanEditConfigurationNow,
  useConfigurationIsPersonal,
} from "./configuration-source";
import {
  endsAdminWait,
  linearWithoutBots,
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
}): ReactNode {
  const { listing, need, page } = props;
  const { service } = listing;
  if (!page.canEdit || service === undefined || page.environmentId === null)
    return null;
  if (need === null)
    return linearWithoutBots(listing, page.usage) ? <NewBotButton /> : null;
  switch (need.kind) {
    case "admin":
      return (
        <AdminLinkActions
          need={need}
          service={service}
          environmentId={page.environmentId}
          page={page}
        />
      );
    case "teams":
      return need.url === null ? null : <OpenLinearButton url={need.url} />;
    case "approval":
      return null;
  }
}

function NewBotButton(): ReactNode {
  const navigate = useNavigate();
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() => openNewBot(navigate)}
    >
      {COPY.newBot}
    </Button>
  );
}

function OpenLinearButton(props: { readonly url: string }): ReactNode {
  const openLink = useOpenLink();
  return (
    <Button
      type="button"
      variant="outline"
      onClick={(event) => void openLink(props.url, "account", event)}
    >
      {COPY.openLinear}
      <ArrowUpRight aria-hidden />
    </Button>
  );
}

/** Copies a link for a Linear admin, or stops waiting for one. */
function AdminLinkActions(props: {
  readonly need: AdminNeed;
  readonly service: EnvironmentConnectorSummary;
  readonly environmentId: string;
  readonly page: ConnectorListPage;
}): ReactNode {
  const { need, page } = props;
  const personal = useConfigurationIsPersonal();
  const mayEdit = useCanEditConfigurationNow();
  const slot = useWriteSlot<"copy" | "cancel">();
  const link = useLinearAdminLinkCreate();
  const wait = useLinearAdminWaitEnd();
  const refused = (line: string): void =>
    page.onIssue({ kind: "refused", line });
  const { copied, copyWith } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: () => refused(LINK_COPY_FAILED),
  });
  const write = {
    environmentId: props.environmentId,
    actionSnapshot: props.service.actionSnapshot,
    read: page.rows.read,
    viewCurrent: mayEdit,
  };
  const inert = page.held || slot.holder !== null;
  const copyLink = (): void => {
    const release = slot.take("copy");
    if (release === null) return;
    page.onIssue(null);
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
    page.onIssue(null);
    void wait
      .mutateAsync(write)
      .catch(() => refused(COPY.cancelFailed))
      .finally(release);
  };
  const label = need.asked === null ? COPY.copyAdminLink : COPY.copyLink;
  return (
    <>
      {need.asked === null || need.asked.mine ? (
        <Button
          type="button"
          variant={need.asked === null ? "default" : "outline"}
          disabled={inert}
          onClick={copyLink}
        >
          {copied ? <Check aria-hidden /> : null}
          {copied ? COPY.copied : label}
          {slot.holder === "copy" && !copied ? <MutedAgentSpinner /> : null}
        </Button>
      ) : null}
      {endsAdminWait(need, personal) ? (
        <Button type="button" variant="ghost" disabled={inert} onClick={cancel}>
          {COPY.cancel}
          {slot.holder === "cancel" ? <MutedAgentSpinner /> : null}
        </Button>
      ) : null}
    </>
  );
}
