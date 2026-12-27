import { Fragment, useRef, useState, type ReactNode } from "react";
import {
  JIRA_APP_COPY,
  jiraSiteAddress,
} from "@traycer/protocol/environment/connector-jira-app";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { ConnectorRowPanel } from "@/components/settings/environment/connector-list-row";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  useJiraAppWatch,
  type BotJiraApp,
} from "@/hooks/bot-connectors/use-bot-jira-app";
import {
  useSeveralJiras,
  type JiraAppsPage,
} from "@/hooks/bot-connectors/use-jira-app-bots-query";
import { useJiraAppTriggers } from "@/hooks/bot-connectors/use-jira-app-triggers";
import { useOpenLink } from "@/lib/links/open-link";
import type { ChannelRowMenu } from "./channel-row";
import {
  JIRA_ROW_TONE,
  jiraAppCancel,
  jiraAppNext,
  jiraAppRefused,
  jiraAppStanding,
  jiraSitesToChoose,
  useJiraAppActions,
  type ConnectedJiraApp,
  type JiraAppRights,
} from "./jira-app-view";
import { useServiceNameEditor } from "./service-name-dialog";
import { ServiceRow, ServiceRowActions, ServiceRowButton } from "./service-row";

function canDismiss(jiraApp: BotJiraApp, may: JiraAppRights): boolean {
  if (may.add && jiraAppRefused(jiraApp)) return true;
  return (
    may.remove &&
    jiraApp.query.data?.state === "connected" &&
    jiraApp.trouble === "not_removed"
  );
}

function connectionName(
  jiraApp: BotJiraApp,
  siteShown: boolean,
): string | null {
  const { data } = jiraApp.query;
  return data?.state === "connected" && siteShown
    ? jiraSiteAddress(data.siteUrl)
    : null;
}

/** Jira in the bot editor, for a bot that is there, or on its way, by its own name. */
export function JiraAppChannel(props: {
  /** The bot's own computer. */
  readonly hostId: string;
  readonly jiraApp: BotJiraApp;
  readonly may: JiraAppRights;
  /** Opens what the bot listens to there. */
  readonly menu: ChannelRowMenu | null;
}): ReactNode {
  const { jiraApp, may } = props;
  const { data } = jiraApp.query;
  useJiraAppWatch(jiraApp);
  const more = useRef<HTMLSpanElement>(null);
  const [asked, setAsked] = useState<{
    readonly app: ConnectedJiraApp;
    readonly opener: HTMLElement | null;
  } | null>(null);
  const connected = data?.state === "connected";
  const editor = useServiceNameEditor({
    bot: jiraApp.bot,
    provider: "jira",
    installKey: connected && may.add ? data.installKey : null,
    disabled: jiraApp.writing !== null,
    onConnect: jiraApp.connect,
  });
  const actions = useJiraAppActions(
    jiraApp,
    may,
    (app) =>
      setAsked({ app, opener: more.current?.querySelector("button") ?? null }),
    editor.actions,
  );
  const siteShown = useSeveralJiras(props.hostId, connected);
  const { tone, line } = jiraAppStanding(jiraApp, may, siteShown);
  const making = data?.state === "creating" || jiraApp.writing === "connect";
  return (
    <div className="min-w-0">
      <ServiceRow
        provider="jira"
        connection={connectionName(jiraApp, siteShown)}
        status={editor.pending ?? { text: line, tone: JIRA_ROW_TONE[tone] }}
        menu={props.menu}
        below={editor.refusal}
      >
        {may.add ? <JiraAppStandingButtons jiraApp={jiraApp} /> : null}
        {canDismiss(jiraApp, may) ? (
          <ServiceRowButton quiet onClick={jiraApp.dismiss}>
            {COPY.dismiss}
          </ServiceRowButton>
        ) : null}
        {may.remove && making ? <CancelMaking jiraApp={jiraApp} /> : null}
        {actions.length === 0 ? null : (
          <span ref={more} className="contents">
            <ServiceRowActions
              setButton={undefined}
              provider="jira"
              handle={line}
              actions={actions}
            />
          </span>
        )}
      </ServiceRow>
      {editor.dialog}
      {may.add ? <JiraSites jiraApp={jiraApp} /> : null}
      {asked !== null && may.remove && connected ? (
        <RemoveJiraAppDialog
          jiraApp={jiraApp}
          app={asked.app}
          opener={asked.opener}
          onClose={() => setAsked(null)}
        />
      ) : null}
    </div>
  );
}

/** The one thing to press next, for someone who may add the bot. */
export function JiraAppStandingButtons(props: {
  readonly jiraApp: BotJiraApp;
}): ReactNode {
  const next = jiraAppNext(props.jiraApp);
  return next === null ? null : (
    <ServiceRowButton
      quiet={false}
      disabled={next.disabled}
      onClick={next.onPress}
    >
      {next.label}
      {next.pending ? <MutedAgentSpinner /> : null}
    </ServiceRowButton>
  );
}

function CancelMaking(props: { readonly jiraApp: BotJiraApp }): ReactNode {
  const { disabled, onPress } = jiraAppCancel(props.jiraApp);
  return (
    <ServiceRowButton quiet disabled={disabled} onClick={onPress}>
      {COPY.cancel}
    </ServiceRowButton>
  );
}

export function RemoveJiraAppDialog(props: {
  readonly jiraApp: BotJiraApp;
  readonly app: ConnectedJiraApp;
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const { jiraApp, app, onClose } = props;
  const triggers = useJiraAppTriggers(jiraApp.bot, app.installKey);
  const [failed, setFailed] = useState(false);
  const confirm = () => {
    const saving = jiraApp.disconnect(app.installKey);
    if (!saving) return;
    setFailed(false);
    void saving.then((removed) => {
      if (removed) onClose();
      else setFailed(true);
    });
  };
  return (
    <ConfirmDestructiveDialog
      open
      returnFocusTo={props.opener}
      onOpenChange={onClose}
      title={JIRA_APP_COPY.removeAsked(app.name)}
      description={
        <JiraAppsLeft
          text={JIRA_APP_COPY.removing(app.name, triggers)}
          pages={[{ label: JIRA_APP_COPY.openApps, url: app.manageUrl }]}
        />
      }
      cascadeSummary={null}
      blockedReason={null}
      actionLabel={COPY.remove}
      isPending={jiraApp.writing === "disconnect"}
      onConfirm={confirm}
    >
      {failed ? (
        <p role="alert" className="px-5 pb-5 text-ui-sm text-destructive">
          Couldn't remove it. Try again.
        </p>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}

/** What leaving Jira costs, then the pages where a Jira admin can finish it. */
export function JiraAppsLeft(props: {
  readonly text: string;
  readonly pages: readonly JiraAppsPage[];
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <>
      {props.text}
      {props.pages.map(({ label, url }) => (
        <Fragment key={url}>
          {" "}
          <Button
            type="button"
            variant="link"
            size="inline"
            onClick={() => void openLink(url, "account", null)}
          >
            {label}
          </Button>
        </Fragment>
      ))}
    </>
  );
}

/** The Jira sites to choose from, each on a line of its own. */
export function JiraSites(props: { readonly jiraApp: BotJiraApp }): ReactNode {
  const { jiraApp } = props;
  const { data } = jiraApp.query;
  const sites = jiraSitesToChoose(jiraApp);
  if (data?.state !== "confirm" || sites.length === 0) return null;
  return (
    <ConnectorRowPanel>
      {sites.map((siteUrl) => (
        <div key={siteUrl} className="flex min-w-0 items-center gap-3">
          <span className="min-w-0 flex-1 text-ui-sm wrap-anywhere">
            {jiraSiteAddress(siteUrl)}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`${COPY.connect} ${jiraSiteAddress(siteUrl)}`}
            disabled={jiraApp.writing !== null}
            onClick={() => jiraApp.confirm(data.installKey, siteUrl)}
          >
            {COPY.connect}
          </Button>
        </div>
      ))}
    </ConnectorRowPanel>
  );
}
