import { Fragment, type ReactNode } from "react";
import { Zap } from "lucide-react";
import { ProfileBadgedHarnessIcon } from "@/components/providers/profile-badged-harness-icon";
import {
  findPermissionOption,
  type PermissionMode,
} from "@/components/home/data/landing-options";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  deriveOwnerSettingsHeader,
  type OwnerSettingsHeaderView,
} from "@/components/worktree/worktree-owner-settings-model";
import { harnessProfiles } from "@/components/worktree/worktree-owner-settings-profiles";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import {
  useGuiHarnessCatalogForClient,
  useGuiHarnessModelsWarmup,
} from "@/hooks/harnesses/use-gui-harness-catalog";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useTraycerAccounts } from "@/hooks/traycer-accounts/use-traycer-accounts";
import { useChatById } from "@/lib/epic-selectors";

interface SettingsSegment {
  readonly key: string;
  readonly node: ReactNode;
}

/**
 * The hover card resolves settings by owner ID so the sidebar needs no
 * settings prop. Use the owner's host catalog for labels and fall back to
 * raw slugs when the host or entry is missing.
 *
 * It renders only while the hover card is open (mounted by `HoverCard`,
 * which has no `forceMount`), so nothing here can fire before open: the catalog
 * observer attaches on open and detaches on close.
 *
 * Opening can refetch availability after its 15-minute stale time. Models
 * use staleTime: Infinity. Keep the catalog in cached-only mode and warm
 * just the available subject harness. A cold listModels request across all
 * harnesses could start a provider server for each one.
 */
export function WorktreeOwnerSettingsHeader(props: {
  readonly ownerId: string;
  readonly hostId: string;
  readonly epicId: string;
}): ReactNode {
  const chat = useChatById(props.ownerId);
  const localChatSettings = chat?.settings ?? null;
  // Pinned to the OWNER's host, not the tab's or the app-active one - shared
  // with the provider-list read below, which needs the same host for the same
  // reason. A chat on another of the viewer's hosts is served by that host.
  const hostClient = useHostClientForHostId(props.hostId);
  // Ask the host even if local settings exist. Registry rows can have only
  // a harness summary, and an existing local tuple can go stale after the
  // host updates run settings or the profile.
  const runSettingsQuery = useChatRunSettings({
    client: hostClient,
    epicId: props.epicId,
    chatId: props.ownerId,
    enabled: true,
  });
  // Keyed on whether the read SETTLED, not on whether it produced a tuple.
  // `{ settings: null }` is a successful answer - the host stating this chat has
  // no persisted tuple - and it has to outrank a stale local one, so coalescing
  // with `??` would be wrong: it would fall through to a frozen doc tuple the
  // host just contradicted. Local carries the card only while there is no answer
  // to prefer: in flight, errored, `E_HOST_UNSUPPORTED`, or no reachable host to
  // ask (the query is disabled and never settles). That keeps every fallback
  // that matters without letting absence-of-answer impersonate an answer.
  const chatSettings = runSettingsQuery.isSuccess
    ? runSettingsQuery.data.settings
    : localChatSettings;
  const hasSubject = chatSettings !== null;
  const subjectHarnessId = chatSettings?.harnessId ?? null;

  // The dynamic label source, gated on `hasSubject` so a legacy row with no
  // settings never mounts the reads at all. Warm entries render from cache;
  // see the component doc above for when an open can still refetch.
  //
  // Share the composer's host-keyed model cache. A missing client disables
  // the read so labels never borrow another host's catalog. Warm only the
  // harness whose settings the card displays.
  const catalog = useGuiHarnessCatalogForClient(hostClient, null, {
    enabled: hasSubject,
    subscribed: hasSubject,
    modelsFetch: "cached-only",
  });
  // Gated on the subject's availability, not just `hasSubject`: the tuple is
  // persisted history, so it can name a harness the owner's host has since
  // disabled or lost - and an availability-blind warmup would hit that
  // provider's `listModels` on every card open (the fan-out and the picker
  // both fetch available harnesses only). Until the harness list resolves,
  // availability is unknown and the warmup simply waits; an unavailable
  // subject keeps the documented raw-slug fallback.
  const subjectAvailable =
    catalog.harnesses.find((harness) => harness.id === subjectHarnessId)
      ?.available === true;
  useGuiHarnessModelsWarmup(hostClient, subjectHarnessId, {
    enabled: hasSubject && subjectAvailable,
    subscribed: hasSubject,
  });

  // A null profileId can match the ambient profile. Subscribe even then
  // so its dot can appear when the cache fills without fetching the list.
  const providersList = useProvidersListForClient(hostClient, {
    enabled: false,
    subscribed: true,
  });
  const accounts = useTraycerAccounts({
    hostId: props.hostId,
    list: providersList.data,
    staged: undefined,
    resting: undefined,
  });
  if (chatSettings === null) return null;
  const view = deriveOwnerSettingsHeader({
    settings: chatSettings,
    harnesses: catalog.harnesses,
    profiles:
      subjectHarnessId === "traycer" && accounts.kind === "listed"
        ? accounts.rows
        : harnessProfiles(
            providersList.data?.providers ?? null,
            subjectHarnessId,
          ),
  });
  return (
    <OwnerSettingsHeaderRows view={view} updatedAt={chat?.updatedAt ?? null} />
  );
}

/**
 * Keep settings on one line so permission mode stays visible. A profile
 * dot on the harness mark avoids wrapping long account names. At the
 * width limit, the model and reasoning labels can both truncate.
 */
function OwnerSettingsHeaderRows(props: {
  readonly view: OwnerSettingsHeaderView;
  readonly updatedAt: number | null;
}): ReactNode {
  const { view } = props;
  // Collected as a list, then dot-joined - so a separator can only ever land
  // BETWEEN two values that are actually present. Conditioning each dot on its
  // own neighbours is what produces a leading dot when the model is absent, or
  // a doubled one when reasoning is; that bug re-appears with every field
  // added. Here a missing field simply drops out and its neighbours close up.
  const allSegments: ReadonlyArray<SettingsSegment | null> = [
    view.modelLabel === null && view.serviceTierLabel === null
      ? null
      : {
          key: "model",
          node: (
            // Let long model names truncate to leave room for permissions.
            <span
              className="flex min-w-0 items-center gap-1 truncate font-medium"
              data-testid="owner-settings-model"
            >
              {view.modelLabel === null ? null : (
                <span className="min-w-0 truncate">{view.modelLabel}</span>
              )}
              {view.serviceTierLabel !== null ? (
                <Zap
                  aria-label={`Speed: ${view.serviceTierLabel}`}
                  className="size-3.5 shrink-0 fill-current text-warning-foreground"
                  strokeWidth={2}
                />
              ) : null}
            </span>
          ),
        },
    view.reasoningLabel === null
      ? null
      : {
          key: "reasoning",
          node: (
            // Second to give way, after the model. NOT `shrink-0`: this label
            // comes from the harness catalog (`supportedReasoningEfforts[].label`),
            // i.e. provider-supplied text we do not bound. If every segment but
            // the model were unshrinkable, a verbose one could push the row past
            // the card's ceiling and - since the card is `overflow-hidden` - clip
            // the permission mode off the right edge with no ellipsis at all.
            <span
              className="min-w-0 truncate text-muted-foreground"
              data-testid="owner-settings-reasoning"
            >
              {view.reasoningLabel}
            </span>
          ),
        },
    {
      key: "permissions",
      node: <OwnerSettingsPermission mode={view.permissionMode} />,
    },
  ];
  const segments = allSegments.filter(
    (segment): segment is SettingsSegment => segment !== null,
  );
  return (
    <span
      className="flex flex-nowrap items-center gap-2 whitespace-nowrap border-b border-border/70 px-3 py-2 text-ui-xs"
      data-testid="owner-settings-header"
    >
      <OwnerSettingsHarnessMark view={view} />
      {segments.map((segment, index) => (
        <Fragment key={segment.key}>
          {index === 0 ? null : (
            // The separator the collapsed model picker uses
            // (`harness-model-trigger.tsx`), so the two surfaces read as one
            // vocabulary. Never follows the harness mark - a bullet hanging off
            // an icon reads as debris rather than as joining two values.
            <span
              aria-hidden="true"
              className="shrink-0 text-muted-foreground/70"
            >
              ·
            </span>
          )}
          {segment.node}
        </Fragment>
      ))}
      {props.updatedAt === null ? null : (
        // `ml-auto` pins it to the far right whenever the line is shorter than
        // the card's floor width; at the ceiling the auto margin collapses and
        // it simply trails the settings across a `gap-2`.
        <OwnerSettingsUpdatedAt updatedAt={props.updatedAt} />
      )}
    </span>
  );
}

/**
 * Harness brand mark carrying the profile as a corner dot - the composer
 * model-picker trigger's exact pairing (`harness-model-trigger.tsx`), down to
 * the `size-4` mark and the `compact` corner dot, so the same account reads as
 * the same mark whether you are picking it or auditing it.
 *
 * AccentDot is aria-hidden. Name the harness and profile together on the
 * mark because the account has no separate text label.
 */
function OwnerSettingsHarnessMark(props: {
  readonly view: OwnerSettingsHeaderView;
}): ReactNode {
  return (
    <ProfileBadgedHarnessIcon
      harnessId={props.view.harnessId}
      harnessName={props.view.harnessName}
      profileAccentDot={props.view.profileAccentDot}
      iconClassName="size-4 shrink-0"
      className={undefined}
      testId="owner-settings-harness-mark"
    />
  );
}

/**
 * Resolve icon and label from the same permission option so the icon
 * cannot suggest a different level of access.
 */
function OwnerSettingsPermission(props: {
  readonly mode: PermissionMode;
}): ReactNode {
  const option = findPermissionOption(props.mode);
  const Icon = option.icon;
  return (
    <span
      className="flex shrink-0 items-center gap-1 text-muted-foreground"
      data-testid="owner-settings-permissions"
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      <span>{option.label}</span>
    </span>
  );
}

/**
 * Isolate useCompactRelativeTime so timer ticks repaint just the timestamp.
 */
function OwnerSettingsUpdatedAt(props: {
  readonly updatedAt: number;
}): ReactNode {
  const relative = useCompactRelativeTime(props.updatedAt);
  return (
    <span
      className="ml-auto shrink-0 whitespace-nowrap tabular-nums text-muted-foreground"
      data-testid="owner-settings-updated-at"
    >
      {relative}
    </span>
  );
}
