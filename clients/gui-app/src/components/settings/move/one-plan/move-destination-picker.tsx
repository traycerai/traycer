import { Badge } from "@/components/ui/badge";
import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  EnvironmentDescriptorV11,
  EnvironmentMembersResponseV12,
} from "@traycer/protocol/host/environment/contracts";
import {
  ArrowRight,
  ChevronRight,
  Cloud,
  Laptop,
  Search,
  Users,
} from "lucide-react";
import {
  configurationRoleOf,
  mayChangeConfiguration,
} from "@/components/settings/environment/configuration-source";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { useHostsRunningPersonal } from "@/components/settings/environment/use-hosts-running-configuration";
import { buildCloudDetailMetaLine } from "@/components/settings/environments/environments-page-model";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMembersPages } from "@/hooks/environment/use-environment-members-list";
import { subscribeToQueryFamily } from "@/lib/query/subscribe-to-query-family";
import type {
  MoveDestination,
  OpenMoveDialogArgs,
} from "@/stores/settings/one-plan-move-store";

const SEARCH_THRESHOLD = 8;
const EMPTY_ENVIRONMENTS: readonly EnvironmentDescriptorV11[] = [];

interface PickerOption<T = MoveDestination> {
  readonly id: string;
  readonly destination: T;
  readonly title: string;
  readonly subtitle: string;
  readonly icon: "local" | "personal" | "team";
}

function formatPersonalHostsCount(count: number): string {
  if (count === 0) return "No hosts yet";
  return count === 1 ? "1 host" : `${String(count)} hosts`;
}

function cachedMembersPage(
  queryClient: QueryClient,
  key: QueryKey,
): EnvironmentMembersResponseV12 | undefined {
  const state = queryClient.getQueryState<EnvironmentMembersResponseV12>(key);
  return state?.status === "success" && !state.isInvalidated
    ? state.data
    : undefined;
}

function readCachedMemberCount(
  queryClient: QueryClient,
  viewerUserId: string,
  pageKey: (environmentId: string, cursor: string | null) => QueryKey,
  environmentId: string,
): number | null {
  if (viewerUserId.length === 0) return null;
  let cursor: string | null = null;
  let total = 0;
  let legacyCount = 0;
  const seen = new Set<string | null>();
  for (;;) {
    if (seen.has(cursor)) return null;
    seen.add(cursor);
    const page = cachedMembersPage(queryClient, pageKey(environmentId, cursor));
    if (page === undefined) return null;
    if (cursor === null) legacyCount = page.legacyMembers.length;
    total += page.members.length;
    if (page.nextCursor === null) return total + legacyCount;
    cursor = page.nextCursor;
  }
}

function descriptorMemberCount(env: EnvironmentDescriptorV11): number | null {
  if (!Object.hasOwn(env, "memberCount")) return null;
  const value: unknown = Reflect.get(env, "memberCount");
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

function resolveTeamMemberCount(input: {
  readonly queryClient: QueryClient;
  readonly viewerUserId: string;
  readonly pageKey: (environmentId: string, cursor: string | null) => QueryKey;
  readonly env: EnvironmentDescriptorV11;
  readonly listFailed: boolean;
}): number | null {
  const { queryClient, viewerUserId, pageKey, env, listFailed } = input;
  const cachedCount = readCachedMemberCount(
    queryClient,
    viewerUserId,
    pageKey,
    env.environmentId,
  );
  if (cachedCount !== null) return cachedCount;
  const hasMembersEntry =
    viewerUserId.length > 0 &&
    queryClient.getQueryState(pageKey(env.environmentId, null)) !== undefined;
  if (hasMembersEntry || listFailed) return null;
  return descriptorMemberCount(env);
}

function serializeTeamMemberCounts(input: {
  readonly environments: readonly EnvironmentDescriptorV11[];
  readonly queryClient: QueryClient;
  readonly viewerUserId: string;
  readonly pageKey: (environmentId: string, cursor: string | null) => QueryKey;
  readonly listFailed: boolean;
}): string {
  const { environments, queryClient, viewerUserId, pageKey, listFailed } =
    input;
  const parts: string[] = [];
  for (const env of environments) {
    if (env.kind !== "team") continue;
    const count = resolveTeamMemberCount({
      queryClient,
      viewerUserId,
      pageKey,
      env,
      listFailed,
    });
    parts.push(`${env.environmentId}\t${count === null ? "" : String(count)}`);
  }
  return parts.join("\n");
}

function parseTeamMemberCounts(
  serialized: string,
): ReadonlyMap<string, number | null> {
  const counts = new Map<string, number | null>();
  if (serialized.length === 0) return counts;
  for (const entry of serialized.split("\n")) {
    const tab = entry.indexOf("\t");
    if (tab === -1) continue;
    const envId = entry.slice(0, tab);
    const raw = entry.slice(tab + 1);
    counts.set(envId, raw.length === 0 ? null : Number(raw));
  }
  return counts;
}

export function MoveDestinationPicker(props: {
  readonly purpose?: string | undefined;
  readonly hostName: string;
  readonly from: OpenMoveDialogArgs["from"];
  readonly currentTeamId: string | null;
  readonly onSelect: (destination: MoveDestination) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { hostName, from, currentTeamId, onSelect, onClose } = props;
  const envList = useEnvironmentListQuery(true);
  const personal = useHostsRunningPersonal(from !== "personal");
  const personalSubtitle =
    personal.state === "ready" && !personal.thisComputerUnread
      ? formatPersonalHostsCount(personal.hosts.length)
      : "Shared settings";
  const queryClient = useQueryClient();
  // Read cached member counts only; never start a members read from the picker.
  const { viewerUserId, pageKey } = useEnvironmentMembersPages(null, false);
  const environments: readonly EnvironmentDescriptorV11[] =
    envList.data?.environments ?? EMPTY_ENVIRONMENTS;
  const subscribeMembersCache = useCallback(
    (onChange: () => void) =>
      subscribeToQueryFamily(
        queryClient,
        (key) =>
          key[0] === "host" &&
          key[1] === ENVIRONMENT_CLOUD_QUERY_SCOPE &&
          key[2] === "environment.members" &&
          key[4] === viewerUserId,
        onChange,
      ),
    [queryClient, viewerUserId],
  );
  const serializedMemberCounts = useSyncExternalStore(
    subscribeMembersCache,
    () =>
      serializeTeamMemberCounts({
        environments,
        queryClient,
        viewerUserId,
        pageKey,
        listFailed: envList.isError,
      }),
  );

  const options = useMemo((): readonly PickerOption[] => {
    const memberCounts = parseTeamMemberCounts(serializedMemberCounts);
    const items: PickerOption[] = [];
    if (from !== "local") {
      items.push({
        id: "local",
        destination: { kind: "local" },
        title: "Local",
        subtitle: `${hostName}'s own settings`,
        icon: "local",
      });
    }
    if (from !== "personal") {
      items.push({
        id: "personal",
        destination: { kind: "personal" },
        title: "Personal",
        subtitle: personalSubtitle,
        icon: "personal",
      });
    }
    if (from === "team" && currentTeamId === null) return items;
    for (const env of environments) {
      if (env.kind !== "team") continue;
      if (!mayChangeConfiguration(configurationRoleOf(env))) continue;
      if (currentTeamId !== null && env.ownerId === currentTeamId) continue;
      const memberCount = memberCounts.get(env.environmentId) ?? null;
      const { envName, metaLine } = buildCloudDetailMetaLine({
        env: { kind: "team", environmentId: env.environmentId },
        team: {
          environmentId: env.environmentId,
          label: env.label,
          effectiveRole: env.effectiveRole,
          hostCount: env.hostCount,
        },
        hosts: [],
        memberCount,
      });
      items.push({
        id: `team:${env.ownerId}`,
        destination: { kind: "team", teamId: env.ownerId },
        title: envName,
        subtitle: metaLine,
        icon: "team",
      });
    }
    return items;
  }, [
    currentTeamId,
    environments,
    from,
    hostName,
    personalSubtitle,
    serializedMemberCounts,
  ]);

  return (
    <ComputerDestinations
      hostName={hostName}
      options={options}
      currentId={null}
      purpose={props.purpose}
      onSelect={onSelect}
      onClose={onClose}
      pending={envList.isPending}
      retry={envList.isError ? () => void envList.refetch() : null}
    />
  );
}

export function ComputerDestinations<T>(props: {
  readonly hostName: string;
  readonly purpose: string | undefined;
  readonly options: readonly PickerOption<T>[];
  readonly currentId: string | null;
  readonly onSelect: (destination: T) => void;
  readonly onClose: () => void;
  readonly pending: boolean;
  readonly retry: (() => void) | null;
}) {
  const { options, onSelect, onClose, hostName } = props;
  const [query, setQuery] = useState("");
  const showSearch = options.length > SEARCH_THRESHOLD;
  const normalized = query.trim().toLowerCase();
  const visible =
    showSearch && normalized.length > 0
      ? options.filter(
          (option) =>
            option.title.toLowerCase().includes(normalized) ||
            option.subtitle.toLowerCase().includes(normalized),
        )
      : options;

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground/8 text-foreground">
            <ArrowRight className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="wrap-anywhere">{`Move ${hostName} to…`}</DialogTitle>
            <DialogDescription
              className={props.purpose ? "wrap-anywhere" : "sr-only"}
            >
              {props.purpose ??
                "Choose where this computer should get its settings."}
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4"
        data-testid="move-destination-picker"
      >
        {showSearch ? (
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search destinations"
              aria-label="Search destinations"
              className="pl-8"
              data-testid="move-destination-search"
            />
          </div>
        ) : null}
        {props.retry ? (
          <TeamReadFailed
            message="Couldn't load teams."
            onRetry={props.retry}
          />
        ) : null}
        <div className="flex flex-col gap-2">
          {visible.map((option) => (
            <Button
              key={option.id}
              type="button"
              variant="card-row"
              size="card-row"
              className="w-full items-center"
              data-testid={`move-destination-${option.id}`}
              disabled={option.id === props.currentId}
              onClick={() => onSelect(option.destination)}
            >
              <PickerIcon icon={option.icon} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-ui-sm font-medium text-foreground">
                  {option.title}
                </span>
                <span className="truncate text-ui-xs font-normal text-muted-foreground">
                  {option.subtitle}
                </span>
              </span>
              {option.id === props.currentId ? (
                <Badge variant="outline">Current</Badge>
              ) : (
                <ChevronRight
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
            </Button>
          ))}
          {props.pending ? (
            <div
              role="status"
              aria-label="Loading teams"
              className="flex flex-col gap-2"
            >
              <Skeleton className="h-14 w-full rounded-xl" />
              <Skeleton className="h-14 w-full rounded-xl" />
            </div>
          ) : null}
          {!props.pending && visible.length === 0 ? (
            <p className="py-4 text-center text-ui-sm text-muted-foreground">
              No matching destinations.
            </p>
          ) : null}
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          Not now
        </Button>
      </DialogFooter>
    </>
  );
}

function PickerIcon(props: { readonly icon: PickerOption["icon"] }): ReactNode {
  switch (props.icon) {
    case "local":
      return (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-info/10 text-info-foreground">
          <Laptop className="size-4" aria-hidden="true" />
        </span>
      );
    case "personal":
      return (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
          <Cloud className="size-4" aria-hidden="true" />
        </span>
      );
    case "team":
      return (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground/8 text-foreground">
          <Users className="size-4" aria-hidden="true" />
        </span>
      );
  }
}
