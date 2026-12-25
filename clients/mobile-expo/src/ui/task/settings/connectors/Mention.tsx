import { Fragment, useEffect, useState } from "react";
import { ActivityIndicator, ScrollView } from "react-native";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  mentionAccount,
  mentionCopy,
  mentionText,
  PROJECT_OFF_NOTE,
  sameScope,
  takesMentions,
  type MentionScope,
  type MentionService,
  type MentionWorkspace,
} from "@/components/task-bots/bot-channels/mention-model";
import {
  useBotTriggerScopeOptions,
  type BotTriggerScopeOption,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { unnamedPlace } from "@/hooks/bot-triggers/bot-trigger-model";
import { useAppearance } from "../../../appearance";
import { AppText, Symbol } from "../../../shell/controls";
import { useNavigator } from "../../../shell/navigator";
import { Group, Row } from "../../../shell/rows";
import { useConnectorView, type ConnectorView } from "./forms";
import { CopyRow, Field, pageProps, Problem } from "./parts";

/** The settings service narrows a bot to at most this many places. */
const MOST_PLACES = 128;

interface Props {
  readonly view: ConnectorView;
  readonly service: MentionService;
}

function nameIn(view: ConnectorView, workspace: MentionWorkspace): string {
  return view.mentions.names.display(
    workspace,
    view.renamed ? view.name : null,
  );
}

/** What to type on this service, and where when it is narrowed. */
export function MentionSummary({ view, service }: Props) {
  const { provider, choice, where } = service;
  const { failed } = view.mentions.names;
  const texts = new Set(
    service.workspaces.flatMap((workspace) =>
      failed.has(workspace.id)
        ? []
        : (mentionText(provider, nameIn(view, workspace)) ?? []),
    ),
  );
  const narrowed =
    where === null || choice?.state !== "narrowed" ? null : choice.scopes;
  return (
    <>
      {texts.size > 0 && (
        <AppText kind="footnote" tone="muted">
          {[...texts].join(", ")}
        </AppText>
      )}
      {where !== null && narrowed !== null && (
        <AppText kind="footnote" tone="muted">
          {narrowed.length === 0
            ? "Choose where"
            : narrowed.map((scope, index) => (
                <Fragment
                  key={JSON.stringify([scope.installKey, scope.scopeKey])}
                >
                  {index > 0 && ", "}
                  <PlaceName
                    view={view}
                    service={service}
                    optionsKind={where.optionsKind}
                    scope={scope}
                  />
                </Fragment>
              ))}
        </AppText>
      )}
    </>
  );
}

function PlaceName({
  view,
  service: { provider },
  optionsKind,
  scope,
}: Props & { optionsKind: string; scope: MentionScope }) {
  const read = {
    bot: view.channels.bot,
    provider,
    installKey: scope.installKey,
  };
  const named = (places: BotTriggerScopeOptions) =>
    places.options.find((item) => item.key === scope.scopeKey)?.label;
  const places = useBotTriggerScopeOptions({
    ...read,
    scopeKind: optionsKind,
    enabled: scope.label === undefined,
  });
  const label = scope.label ?? named(places);
  // The places leave out a project Traycer can't post to.
  const projects = useBotTriggerScopeOptions({
    ...read,
    scopeKind: "project",
    enabled:
      provider === "gitlab" &&
      label === undefined &&
      places.status !== "loading",
  });
  return label ?? named(projects) ?? unnamedPlace(provider, scope.scopeKey);
}

/** How the bot is mentioned on one service, and where it answers. */
export function MentionPage({ identity }: { identity: string }) {
  const view = useConnectorView();
  const go = useNavigator();
  const { mentions, channels, saving, sandboxRemoved } = view;
  const { names } = mentions;
  const service = mentions.installed.find((row) => row.identity === identity);
  const gone = service === undefined;
  useEffect(() => {
    if (gone) go.back();
  }, [gone, go]);
  if (service === undefined) return null;
  const removeLocked =
    !channels.canEdit || saving || mentions.pending || names.pending;
  const locked = removeLocked || sandboxRemoved;
  const { workspaces, installs, where, choice } = service;
  return (
    <ScrollView {...pageProps}>
      {names.unavailable && (
        <Problem
          line="Mention changes unavailable"
          tone="muted"
          action={{
            label: "Discard changes",
            disabled: removeLocked,
            onPress: names.discardUnavailable,
          }}
        />
      )}
      {workspaces.length === 0 && (
        <Problem line="Mention name unavailable" tone="muted" action={null} />
      )}
      {workspaces.map((workspace) => (
        <Name
          key={workspace.id}
          view={view}
          service={service}
          workspace={workspace}
          locked={locked}
        />
      ))}
      {where !== null && (
        <>
          <Group title="Where">
            <Row
              title={where.allLabel}
              trailing={choice?.state === "everywhere" ? "check" : undefined}
              disabled={locked}
              onPress={() => mentions.choose(service, "everywhere", [])}
            />
          </Group>
          {installs.map(({ installKey, accountDisplayName }) => (
            <Places
              key={installKey}
              view={view}
              service={service}
              optionsKind={where.optionsKind}
              installKey={installKey}
              account={
                installs.length === 1
                  ? null
                  : (accountDisplayName ?? installKey)
              }
              locked={locked}
            />
          ))}
        </>
      )}
    </ScrollView>
  );
}

function Name({
  view,
  service,
  workspace,
  locked,
}: Props & { workspace: MentionWorkspace; locked: boolean }) {
  const { names } = view.mentions;
  const { provider, workspaces } = service;
  const edit =
    !names.lostTarget && names.editing?.workspace.id === workspace.id
      ? names.editing
      : null;
  const name = nameIn(view, workspace);
  const text = mentionText(provider, name);
  const failed = names.failed.has(workspace.id);
  const label =
    workspace.workspaceLabel ||
    (workspace.scopeKey
      ? unnamedPlace(provider, workspace.scopeKey)
      : workspace.installKey);
  const begin = () => {
    void names.accept().then((left) => {
      if (left) names.begin(service, workspace);
    });
  };
  return (
    <>
      <Group
        title={
          workspaces.length > 1
            ? label
            : `Mention on ${connectorProviderLabel(provider)}`
        }
      >
        {edit !== null ? (
          <Field
            label="Mention name"
            prefix={mentionAccount(provider)}
            autoFocus
            editable={!locked}
            value={edit.text}
            onChangeText={names.change}
            onSubmitEditing={() => void names.accept()}
          />
        ) : failed || text === null ? (
          <Row title="Name unavailable" tone="muted" />
        ) : (
          <CopyRow
            title={text}
            subtitle={undefined}
            copy={mentionCopy(provider, text)}
          />
        )}
        {edit === null &&
          workspace.workspaceKey &&
          (name !== view.name || failed) && (
            <Row
              title="Edit mention name"
              symbol="pencil"
              disabled={locked}
              onPress={begin}
            />
          )}
      </Group>
      {edit?.error && (
        <AppText
          kind="footnote"
          tone="error"
          accessibilityRole="alert"
          style={{ paddingHorizontal: 32, paddingTop: 6 }}
        >
          {edit.error}
        </AppText>
      )}
    </>
  );
}

interface PlacesProps extends Props {
  readonly optionsKind: string;
  readonly installKey: string;
  readonly locked: boolean;
}

/** The places of one account. With several accounts each opens on a press. */
function Places({
  account,
  ...props
}: PlacesProps & { account: string | null }) {
  const [open, setOpen] = useState(account === null);
  const { colors } = useAppearance();
  if (account !== null && !open)
    return (
      <Group>
        <Row
          title={account}
          trailing={
            <Symbol name="chevron.down" size={13} color={colors.muted} />
          }
          onPress={() => setOpen(true)}
        />
      </Group>
    );
  return <OpenPlaces {...props} account={account} />;
}

const PROJECT_NOTES = {
  unavailable: "Hears events, can’t reply",
  plan: "Hears events, can’t reply",
  "setting-up": "Setting up",
} as const;

function OpenPlaces({
  view,
  service,
  optionsKind,
  installKey,
  account,
  locked,
}: PlacesProps & { account: string | null }) {
  const { bot } = view.channels;
  const { provider, choice } = service;
  const { colors } = useAppearance();
  const places = useBotTriggerScopeOptions({
    bot,
    provider,
    installKey,
    scopeKind: optionsKind,
    enabled: true,
  });
  const scopes = choice?.scopes ?? [];
  const options = places.options.filter(
    ({ key }) =>
      key !== "all" && takesMentions(service, { installKey, scopeKey: key }),
  );
  const projects =
    provider === "gitlab" && places.status !== "loading"
      ? unlistedProjects(service, installKey, options)
      : [];
  const all = useBotTriggerScopeOptions({
    bot,
    provider,
    installKey,
    scopeKind: "project",
    enabled: projects.some((project) => project.label === undefined),
  });
  const toggle = (scope: MentionScope, checked: boolean) =>
    view.mentions.choose(
      service,
      "narrowed",
      checked
        ? scopes.filter((item) => !sameScope(item, scope))
        : [...scopes, scope],
    );
  const rows = [
    ...options.map((option) => {
      const scope = { installKey, scopeKey: option.key, label: option.label };
      const checked = scopes.some((item) => sameScope(item, scope));
      return (
        <Row
          key={option.key}
          title={option.label}
          trailing={checked ? "check" : undefined}
          disabled={locked || (!checked && scopes.length >= MOST_PLACES)}
          onPress={() => toggle(scope, checked)}
        />
      );
    }),
    ...projects.map(({ scopeKey, note, label: own }) => {
      const label =
        own ??
        [...places.options, ...all.options].find(
          (item) => item.key === scopeKey,
        )?.label ??
        unnamedPlace(provider, scopeKey);
      const scope = { installKey, scopeKey, label };
      const checked = scopes.some((item) => sameScope(item, scope));
      return (
        <Row
          key={scopeKey}
          title={label}
          subtitle={note}
          trailing={checked ? "check" : undefined}
          disabled={locked || !checked}
          onPress={() => toggle(scope, checked)}
        />
      );
    }),
    ...(places.status === "loading"
      ? [
          <Row
            key="loading"
            title="Loading…"
            tone="muted"
            leading={<ActivityIndicator size="small" color={colors.muted} />}
          />,
        ]
      : []),
    ...(places.retry === null
      ? []
      : [
          <Row
            key="retry"
            title="Retry"
            tone="accent"
            onPress={places.retry}
          />,
        ]),
    ...(places.hasMore
      ? [
          <Row
            key="more"
            title="Show more"
            tone="accent"
            disabled={places.loadingMore}
            onPress={() => void places.loadMore()}
          />,
        ]
      : []),
  ];
  return rows.length === 0 ? null : (
    <Group title={account ?? undefined}>{rows}</Group>
  );
}

/**
 * The projects no place lists: a connected one Traycer can't post to, and one
 * the bot is narrowed to that is no longer connected.
 */
function unlistedProjects(
  service: MentionService,
  installKey: string,
  covered: readonly BotTriggerScopeOption[],
): readonly {
  readonly scopeKey: string;
  readonly label: string | undefined;
  readonly note: string | undefined;
}[] {
  const connected = service.projects.filter(
    (project) => project.installKey === installKey,
  );
  const scopes: readonly MentionScope[] = service.choice?.scopes ?? [];
  const listed = new Set(covered.map((option) => option.key));
  return [
    ...connected.flatMap(({ scopeKey, state, label }) =>
      state === "ready"
        ? []
        : [{ scopeKey, label, note: PROJECT_NOTES[state] }],
    ),
    ...scopes
      .filter(
        (scope) =>
          scope.installKey === installKey &&
          !connected.some((project) => project.scopeKey === scope.scopeKey),
      )
      .map(({ scopeKey, label }) => ({
        scopeKey,
        label,
        note: service.listsProjects ? PROJECT_OFF_NOTE : undefined,
      })),
  ].filter((project) => !listed.has(project.scopeKey));
}
