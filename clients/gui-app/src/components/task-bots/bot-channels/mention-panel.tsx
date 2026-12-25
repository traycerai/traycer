import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Pencil } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  useBotTriggerScopeOptions,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";
import { unnamedPlace } from "@/hooks/bot-triggers/bot-trigger-model";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { cn } from "@/lib/utils";
import { BotEditorOverlay } from "../bot-editor-overlay";
import { TypedText } from "./channel-row";
import { ChannelSubmenu } from "./channel-submenu";
import {
  PROJECT_OFF_NOTE,
  mentionAccount,
  mentionCopy,
  mentionText,
  sameScope,
  takesMentions,
  type MentionService,
  type MentionWorkspace,
  type MentionScope,
} from "./mention-model";
import type { BotMentionsForm } from "./use-bot-mentions";

export interface MentionServiceProps {
  readonly bot: ConnectorBotKey;
  readonly form: BotMentionsForm;
  readonly service: MentionService;
  readonly profile: string;
  readonly locked: boolean;
}

function workspaceLabel(
  provider: MentionService["provider"],
  workspace: MentionWorkspace,
) {
  const { workspaceLabel: label, scopeKey, installKey } = workspace;
  if (label) return label;
  return scopeKey ? unnamedPlace(provider, scopeKey) : installKey;
}

function useMentionFocus(
  editing: boolean,
  locked: boolean,
  error: string | null,
) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing || locked) return;
    const frame = requestAnimationFrame(() => {
      const node = field.current;
      if (!node) return;
      node.focus({ preventScroll: true });
      const viewport = node.closest<HTMLElement>("[data-channel-scroll]");
      const group = node.closest("[data-mention-workspace]");
      if (!viewport || !group) return;
      const box = viewport.getBoundingClientRect();
      const line = group.getBoundingClientRect();
      if (line.top < box.top) viewport.scrollTop += line.top - box.top;
      else if (line.bottom > box.bottom)
        viewport.scrollTop += line.bottom - box.bottom;
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, locked, error]);
  return field;
}

function MentionLine(
  props: MentionServiceProps & { readonly workspace: MentionWorkspace },
) {
  const { service, workspace, form, locked } = props;
  const { names } = form;
  const edit =
    !names.lostTarget && names.editing?.workspace.id === workspace.id
      ? names.editing
      : null;
  const name = names.display(workspace);
  const text = mentionText(service.provider, name);
  const field = useMentionFocus(edit !== null, locked, edit?.error ?? null);

  return (
    <div data-mention-workspace="" className="flex min-w-0 flex-col gap-1">
      {service.workspaces.length > 1 ? (
        <span className="truncate text-ui-xs font-medium">
          {workspaceLabel(service.provider, workspace)}
        </span>
      ) : null}
      {edit ? (
        <>
          <div className="flex min-w-0 items-center gap-1.5 text-ui-sm">
            <span>{mentionAccount(service.provider)}</span>
            <Input
              ref={field}
              aria-label="Mention name"
              aria-invalid={edit.error !== null}
              value={edit.text}
              disabled={locked}
              onChange={(event) => names.change(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void names.accept();
                }
              }}
            />
          </div>
          {edit.error ? (
            <span role="alert" className="text-ui-xs text-destructive">
              {edit.error}
            </span>
          ) : null}
        </>
      ) : (
        <MentionCopy {...props} workspace={workspace} name={name} text={text} />
      )}
    </div>
  );
}

function MentionCopy(
  props: MentionServiceProps & {
    readonly workspace: MentionWorkspace;
    readonly name: string;
    readonly text: string | null;
  },
) {
  const { workspace, service, name, text, profile, locked } = props;
  const { names } = props.form;
  const phone = useBotEditorSheet();
  const failed = names.failed.has(workspace.id);
  return (
    <div className="flex min-w-0 items-center gap-1">
      {failed || !text ? (
        <span className="min-w-0 text-ui-xs">Name unavailable</span>
      ) : (
        <TypedText text={text} copy={mentionCopy(service.provider, text)} />
      )}
      {workspace.workspaceKey && (name !== profile || failed) ? (
        <Button
          type="button"
          variant="ghost"
          size={phone ? "icon-sm-touch" : "icon-xs"}
          aria-label="Edit mention name"
          disabled={locked}
          onClick={() => {
            if (names.editing)
              void names.accept().then((ok) => {
                if (ok) names.begin(service, workspace);
              });
            else names.begin(service, workspace);
          }}
        >
          <Pencil aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

function Place(props: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly note?: string;
  readonly select: () => void;
}) {
  const noted = props.note !== undefined;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={props.checked}
      disabled={props.disabled}
      // The note says why the place is off, so only the name fades.
      retainEnabledAppearance={noted}
      className="w-full justify-between"
      onClick={props.select}
    >
      <span className={cn("truncate", noted && props.disabled && "opacity-50")}>
        {props.label}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
        {props.note}
        {props.checked ? <Check aria-hidden /> : null}
      </span>
    </Button>
  );
}

interface PlacesProps extends MentionServiceProps {
  readonly where: NonNullable<MentionService["where"]>;
}

/** Everywhere, or the places that a service's bot is narrowed to. */
export function MentionPlaces(props: PlacesProps) {
  const { service, form, locked, where } = props;
  const { choice, installs } = service;
  return (
    <>
      <Place
        label={where.allLabel}
        checked={choice?.state === "everywhere"}
        disabled={locked}
        select={() => form.choose(service, "everywhere", [])}
      />
      {installs.map((install) =>
        installs.length === 1 ? (
          <InstallPlaces
            key={install.installKey}
            {...props}
            installKey={install.installKey}
          />
        ) : (
          <AccountPlaces
            key={install.installKey}
            {...props}
            install={install}
          />
        ),
      )}
    </>
  );
}

function InstallPlaces(props: PlacesProps & { readonly installKey: string }) {
  const { bot, service, form, installKey, locked, where } = props;
  const { provider, choice } = service;
  const places = useBotTriggerScopeOptions({
    bot,
    provider,
    installKey,
    scopeKind: where.optionsKind,
    enabled: true,
  });
  const scopes = choice?.scopes ?? [];
  const options = places.options.filter(
    ({ key }) =>
      key !== "all" && takesMentions(service, { installKey, scopeKey: key }),
  );
  const toggle = (scope: MentionScope, checked: boolean) =>
    form.choose(
      service,
      "narrowed",
      checked
        ? scopes.filter((item) => !sameScope(item, scope))
        : [...scopes, scope],
    );
  return (
    <>
      {options.map((option) => {
        const scope = { installKey, scopeKey: option.key, label: option.label };
        const checked = scopes.some((item) => sameScope(item, scope));
        return (
          <Place
            key={option.key}
            label={option.label}
            checked={checked}
            disabled={locked || (!checked && scopes.length >= 128)}
            select={() => toggle(scope, checked)}
          />
        );
      })}
      <PlacesStatus places={places} />
      {provider === "gitlab" && places.status !== "loading" ? (
        <ProjectPlaces
          {...props}
          covered={options}
          named={places.options}
          toggle={toggle}
        />
      ) : null}
    </>
  );
}

function PlacesStatus(props: { readonly places: BotTriggerScopeOptions }) {
  const { places } = props;
  return (
    <>
      {places.status === "loading" ? (
        <span role="status" className="p-2 text-ui-xs">
          Loading…
        </span>
      ) : null}
      {places.retry ? (
        <Button type="button" size="xs" variant="ghost" onClick={places.retry}>
          Retry
        </Button>
      ) : null}
      {places.hasMore ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={places.loadingMore}
          onClick={() => void places.loadMore()}
        >
          Show more
        </Button>
      ) : null}
    </>
  );
}

const PROJECT_NOTES = {
  unavailable: "Hears events, can't reply",
  plan: "Hears events, can't reply",
  "setting-up": "Setting up",
} as const;

/** The projects no place lists: a connected one Traycer can't post to, and one
 * the bot is narrowed to that is no longer connected. */
function ProjectPlaces(
  props: MentionServiceProps & {
    readonly installKey: string;
    readonly covered: BotTriggerScopeOptions["options"];
    readonly named: BotTriggerScopeOptions["options"];
    readonly toggle: (scope: MentionScope, checked: boolean) => void;
  },
) {
  const { bot, service, installKey, covered, locked, toggle } = props;
  const { provider, choice } = service;
  const scopes: readonly MentionScope[] = (choice?.scopes ?? []).filter(
    (scope) => scope.installKey === installKey,
  );
  const connected = service.projects.filter(
    (project) => project.installKey === installKey,
  );
  const listed = new Set(covered.map((option) => option.key));
  const projects = [
    ...connected.flatMap(({ scopeKey, state, label }) =>
      state === "ready"
        ? []
        : [{ scopeKey, label, note: PROJECT_NOTES[state] }],
    ),
    ...scopes
      .filter(
        (scope) =>
          !connected.some((project) => project.scopeKey === scope.scopeKey),
      )
      .map((scope) => ({
        ...scope,
        note: service.listsProjects ? PROJECT_OFF_NOTE : undefined,
      })),
  ].filter((project) => !listed.has(project.scopeKey));
  const all = useBotTriggerScopeOptions({
    bot,
    provider,
    installKey,
    scopeKind: "project",
    enabled: projects.some((project) => project.label === undefined),
  });
  return projects.map(({ scopeKey, note, ...project }) => {
    const label =
      project.label ??
      [...props.named, ...all.options].find((item) => item.key === scopeKey)
        ?.label ??
      unnamedPlace(provider, scopeKey);
    const scope = { installKey, scopeKey, label };
    const checked = scopes.some((item) => item.scopeKey === scopeKey);
    return (
      <Place
        key={scopeKey}
        label={label}
        checked={checked}
        note={note}
        disabled={locked || !checked}
        select={() => toggle(scope, checked)}
      />
    );
  });
}

function AccountPlaces(
  props: PlacesProps & {
    readonly install: MentionService["installs"][number];
  },
) {
  const [open, setOpen] = useState(false);
  const { install } = props;
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={open}
        className="justify-start"
        onClick={() => setOpen(!open)}
      >
        {install.accountDisplayName ?? install.installKey}
      </Button>
      {open ? (
        <InstallPlaces {...props} installKey={install.installKey} />
      ) : null}
    </>
  );
}

/** The name of one place a bot is narrowed to. */
export function ScopeToken(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: MentionService["provider"];
  readonly where: NonNullable<MentionService["where"]>;
  readonly scope: MentionScope;
}) {
  const { bot, scope, provider, where } = props;
  const read = { bot, provider, installKey: scope.installKey };
  const named = (places: BotTriggerScopeOptions) =>
    places.options.find((item) => item.key === scope.scopeKey)?.label;
  const places = useBotTriggerScopeOptions({
    ...read,
    scopeKind: where.optionsKind,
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

/** What to type on this service, and where when it is narrowed. */
export function MentionDetails(props: MentionServiceProps) {
  const { service, form } = props;
  const { provider, choice, where } = service;
  const badgeClass =
    "max-w-full truncate rounded-md bg-foreground/6 px-2 py-1 text-ui-xs text-muted-foreground";
  const texts = new Set(
    service.workspaces.flatMap((workspace) => {
      if (form.names.failed.has(workspace.id)) return [];
      return mentionText(provider, form.names.display(workspace)) ?? [];
    }),
  );
  return (
    <>
      {[...texts].map((text) => (
        <TypedText key={text} text={text} copy={mentionCopy(provider, text)} />
      ))}
      {where === null || choice?.state !== "narrowed" ? null : (
        <>
          {choice.scopes.length === 0 ? (
            <span className={badgeClass}>Choose where</span>
          ) : null}
          {choice.scopes.map((scope) => (
            <span
              className={badgeClass}
              key={JSON.stringify([scope.installKey, scope.scopeKey])}
            >
              <ScopeToken
                bot={props.bot}
                provider={provider}
                where={where}
                scope={scope}
              />
            </span>
          ))}
        </>
      )}
    </>
  );
}

export function MentionPanel(
  props: MentionServiceProps & {
    /** Removing outlives the bot's sandbox, which locks everything else. */
    readonly removeLocked: boolean;
    readonly anchor: HTMLElement | null;
    readonly title: ReactNode;
  },
) {
  const { service, form, title, anchor } = props;
  const { provider, workspaces, where } = service;
  const label = connectorProviderLabel(provider);
  const phone = useBotEditorSheet();
  const close = () => form.leave(() => {});
  const body = (
    <>
      {form.names.unavailable ? (
        <div className="flex flex-wrap items-center gap-2 text-ui-xs">
          Mention changes unavailable
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={props.removeLocked}
            onClick={form.names.discardUnavailable}
          >
            Discard changes
          </Button>
        </div>
      ) : null}
      {workspaces.map((workspace) => (
        <MentionLine key={workspace.id} {...props} workspace={workspace} />
      ))}
      {workspaces.length === 0 ? (
        <span className="text-ui-xs text-muted-foreground">
          Mention name unavailable
        </span>
      ) : null}
      {where === null ? null : (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-ui-xs font-medium text-muted-foreground">
            Where
          </span>
          <div
            role="group"
            aria-label="Where"
            className="flex min-w-0 flex-col rounded-md border p-1"
          >
            <MentionPlaces {...props} where={where} />
          </div>
        </div>
      )}
    </>
  );
  if (phone)
    return (
      <BotEditorOverlay title={title} onClose={close}>
        <div
          data-channel-scroll=""
          className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto"
        >
          {body}
        </div>
        <div className="flex justify-end">
          <Button type="button" size="sm" onClick={close}>
            Done
          </Button>
        </div>
      </BotEditorOverlay>
    );
  if (!anchor) return null;
  return (
    <ChannelSubmenu
      checkingName={form.names.editing !== null}
      anchor={anchor}
      name={label}
      title={title}
      footer={null}
      onClose={close}
    >
      {body}
    </ChannelSubmenu>
  );
}
