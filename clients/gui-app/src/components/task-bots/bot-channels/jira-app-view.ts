import { Copy, LayoutGrid, Link, SquareKanban, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import {
  JIRA_APP_COPY,
  type JiraAppState,
} from "@traycer/protocol/environment/connector-jira-app";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { ConnectorTone } from "@/components/settings/environment/connector-list-row";
import { CONNECT_FAILED } from "@/components/settings/environment/connector-refusal";
import type {
  BotJiraApp,
  JiraAppTrouble,
} from "@/hooks/bot-connectors/use-bot-jira-app";
import { DISCONNECT_FAILED } from "@/hooks/environment/use-direct-connector-action";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenLink } from "@/lib/links/open-link";
import type { ServiceRowAction, ServiceRowStatus } from "./service-row";

/** What a person may do about a bot in Jira. */
export interface JiraAppRights {
  readonly add: boolean;
  /** Also cancels. It outlives the bot's own computer. */
  readonly remove: boolean;
}

export type ConnectedJiraApp = Extract<
  JiraAppState,
  { readonly state: "connected" }
>;

/** What went wrong, and the button that tries again where that can help. */
const TROUBLES: Readonly<
  Record<
    JiraAppTrouble,
    { readonly line: string; readonly again: string | null }
  >
> = {
  app_limit: { line: JIRA_APP_COPY.refused.app_limit, again: null },
  name_unusable: { line: JIRA_APP_COPY.refused.name_unusable, again: null },
  not_added: { line: JIRA_APP_COPY.refused.not_added, again: COPY.tryAgain },
  removed_in_jira: {
    line: JIRA_APP_COPY.refused.removed_in_jira,
    again: JIRA_APP_COPY.addAgain,
  },
  not_confirmed: { line: CONNECT_FAILED, again: null },
  not_removed: { line: DISCONNECT_FAILED, again: null },
};

/** Whether it says why the bot isn't in Jira, which a person can dismiss. */
export function jiraAppRefused({ query, trouble }: BotJiraApp): boolean {
  return trouble !== null && query.data?.state === "none";
}

/** The sites to choose from on lines of their own, where one question isn't enough. */
export function jiraSitesToChoose({
  query,
  trouble,
}: BotJiraApp): readonly string[] {
  const { data } = query;
  return data?.state === "confirm" &&
    (data.siteUrls.length > 1 || trouble !== null)
    ? data.siteUrls
    : [];
}

/** Where a bot on its way into Jira stands. Null for any other. */
export function jiraAppOnItsWay(state: JiraAppState): string | null {
  switch (state.state) {
    case "creating":
      return JIRA_APP_COPY.creating;
    case "install":
      return JIRA_APP_COPY.waiting;
    case "confirm":
      return JIRA_APP_COPY.installed(state.siteUrls);
    case "unavailable":
    case "none":
    case "connected":
      return null;
  }
}

/** One line on how the bot stands in Jira. */
export interface JiraAppStanding {
  readonly tone: Exclude<ConnectorTone, "done">;
  readonly line: string;
}

export const JIRA_ROW_TONE: Readonly<
  Record<JiraAppStanding["tone"], ServiceRowStatus["tone"]>
> = {
  busy: "waiting",
  waiting: "asked",
  asked: "asked",
  attention: "attention",
  plain: "plain",
  failed: "failed",
};

function whichJira(siteUrls: readonly string[]): string {
  return siteUrls.length === 1
    ? JIRA_APP_COPY.confirm(siteUrls[0])
    : JIRA_APP_COPY.confirmOne;
}

export function jiraAppStanding(
  { query, writing, trouble }: BotJiraApp,
  may: JiraAppRights,
  siteShown: boolean,
): JiraAppStanding {
  const { data } = query;
  if (trouble !== null) return { tone: "failed", line: TROUBLES[trouble].line };
  if (data?.state === "connected")
    return {
      tone: "plain",
      line: JIRA_APP_COPY.connected(data.name, siteShown ? data.siteUrl : null),
    };
  if (data !== undefined && "installKey" in data && !may.add)
    return { tone: "waiting", line: JIRA_APP_COPY.waiting };
  if (data?.state === "confirm")
    return { tone: "plain", line: whichJira(data.siteUrls) };
  if (data?.state === "install")
    return { tone: "waiting", line: JIRA_APP_COPY.install };
  return data?.state === "creating" || writing === "connect"
    ? { tone: "busy", line: JIRA_APP_COPY.creating }
    : { tone: "plain", line: COPY.notConnected };
}

export interface JiraAppPress {
  readonly label: string;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}

/** The one thing to press next, where there is one. */
export function jiraAppNext(jiraApp: BotJiraApp): JiraAppPress | null {
  const { query, writing, trouble } = jiraApp;
  const { data } = query;
  const disabled = writing !== null;
  if (data?.state === "install")
    return {
      label: jiraApp.pageNeedsPress ? JIRA_APP_COPY.openPage : COPY.openAgain,
      pending: false,
      disabled,
      onPress: () => jiraApp.openPage(data.url),
    };
  if (data?.state === "confirm")
    return jiraSitesToChoose(jiraApp).length > 0
      ? null
      : {
          label: JIRA_APP_COPY.confirmed,
          pending: writing === "confirm",
          disabled,
          onPress: () => jiraApp.confirm(data.installKey, data.siteUrls[0]),
        };
  const again =
    trouble !== null && jiraAppRefused(jiraApp)
      ? TROUBLES[trouble].again
      : null;
  return again === null
    ? null
    : { label: again, pending: false, disabled, onPress: jiraApp.connect };
}

/** Ends what hasn't connected yet. Until the app has a key there is nothing to end. */
export function jiraAppCancel({
  query: { data },
  writing,
  disconnect,
}: BotJiraApp): Pick<JiraAppPress, "disabled" | "onPress"> {
  const installKey =
    data !== undefined && "installKey" in data ? data.installKey : null;
  return {
    disabled: installKey === null || writing === "disconnect",
    onPress: () => {
      if (installKey !== null) void disconnect(installKey);
    },
  };
}

/** The rare things to do about a bot in Jira. */
export function useJiraAppActions(
  jiraApp: BotJiraApp,
  may: JiraAppRights,
  onRemove: (app: ConnectedJiraApp) => void,
  nameActions: readonly ServiceRowAction[],
): readonly ServiceRowAction[] {
  const { data } = jiraApp.query;
  const openLink = useOpenLink();
  const { copy } = useClipboardCopy({
    resetMs: 0,
    onSuccess: () => toast.success(COPY.copied),
    onError: () => toast.error("Couldn't copy"),
  });
  const plain = { external: false, destructive: false, disabled: false };
  const ending = {
    external: false,
    destructive: true,
    disabled: jiraApp.writing === "disconnect",
  };
  if (data?.state === "connected")
    return [
      {
        ...plain,
        icon: Copy,
        label: JIRA_APP_COPY.copyMention(data.name),
        onSelect: () => copy(`@${data.name}`),
      },
      {
        ...plain,
        icon: SquareKanban,
        label: COPY.openJira,
        external: true,
        onSelect: () => void openLink(data.siteUrl, "service", null),
      },
      {
        ...plain,
        icon: LayoutGrid,
        label: JIRA_APP_COPY.openApps,
        external: true,
        onSelect: () => void openLink(data.manageUrl, "account", null),
      },
      ...nameActions,
      ...(may.remove
        ? [
            {
              ...ending,
              icon: Trash2,
              label: JIRA_APP_COPY.remove,
              asksRemoval: true,
              onSelect: () => onRemove(data),
            },
          ]
        : []),
    ];
  if (data?.state !== "install" && data?.state !== "confirm") return [];
  return [
    ...(may.add
      ? [
          {
            ...plain,
            icon: Link,
            label: JIRA_APP_COPY.copyLink,
            onSelect: () => copy(data.url),
          },
        ]
      : []),
    ...(may.remove
      ? [
          {
            ...ending,
            icon: X,
            label: COPY.cancel,
            onSelect: () => void jiraApp.disconnect(data.installKey),
          },
        ]
      : []),
  ];
}
