import { useMemo, useState, type ReactNode } from "react";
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
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentMembersPages } from "@/hooks/environment/use-environment-members-list";
import type {
  MoveDestination,
  OpenMoveDialogArgs,
} from "@/stores/settings/one-plan-move-store";

const SEARCH_THRESHOLD = 8;

interface PickerOption {
  readonly id: string;
  readonly destination: MoveDestination;
  readonly title: string;
  readonly subtitle: string;
  readonly icon: "local" | "personal" | "team";
}

function formatPersonalHostsCount(count: number): string {
  if (count === 0) return "No hosts yet";
  return count === 1 ? "1 host" : `${String(count)} hosts`;
}

function readCachedMemberCount(
  queryClient: QueryClient,
  pageKey: (environmentId: string, cursor: string | null) => QueryKey,
  environmentId: string,
): number | null {
  let cursor: string | null = null;
  let total = 0;
  const seen = new Set<string | null>();
  for (;;) {
    if (seen.has(cursor)) return null;
    seen.add(cursor);
    const page: EnvironmentMembersResponseV12 | undefined =
      queryClient.getQueryData<EnvironmentMembersResponseV12>(
        pageKey(environmentId, cursor),
      );
    if (page === undefined) return null;
    total += page.members.length;
    if (page.nextCursor === null) return total;
    cursor = page.nextCursor;
  }
}

export function MoveDestinationPicker(props: {
  readonly hostName: string;
  readonly from: OpenMoveDialogArgs["from"];
  readonly currentTeamId: string | null;
  readonly onSelect: (destination: MoveDestination) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { hostName, from, currentTeamId, onSelect, onClose } = props;
  const [query, setQuery] = useState("");
  const envList = useEnvironmentListQuery(true);
  const personal = useHostsRunningPersonal(from !== "personal");
  const queryClient = useQueryClient();
  // Read cached member counts only; never start a members read from the picker.
  const { pageKey } = useEnvironmentMembersPages(null, false);

  const options = useMemo((): readonly PickerOption[] => {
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
        subtitle: formatPersonalHostsCount(personal.hosts.length),
        icon: "personal",
      });
    }
    const environments: readonly EnvironmentDescriptorV11[] =
      envList.data?.environments ?? [];
    for (const env of environments) {
      if (env.kind !== "team") continue;
      if (!mayChangeConfiguration(configurationRoleOf(env))) continue;
      if (currentTeamId !== null && env.ownerId === currentTeamId) continue;
      const memberCount = readCachedMemberCount(
        queryClient,
        pageKey,
        env.environmentId,
      );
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
    envList.data?.environments,
    from,
    hostName,
    pageKey,
    personal.hosts.length,
    queryClient,
  ]);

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
            <DialogTitle>{`Move ${hostName} to…`}</DialogTitle>
            <DialogDescription className="sr-only">
              Choose where this computer should get its settings.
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
        {envList.isError ? (
          <TeamReadFailed
            message="Couldn't load teams."
            onRetry={() => void envList.refetch()}
          />
        ) : null}
        {envList.isPending && options.length === 0 ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-14 w-full rounded-xl" />
            <Skeleton className="h-14 w-full rounded-xl" />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {visible.map((option) => (
              <Button
                key={option.id}
                type="button"
                variant="card-row"
                size="card-row"
                className="w-full items-center"
                data-testid={`move-destination-${option.id}`}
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
                <ChevronRight
                  className="size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              </Button>
            ))}
            {visible.length === 0 ? (
              <p className="py-4 text-center text-ui-sm text-muted-foreground">
                No matching destinations.
              </p>
            ) : null}
          </div>
        )}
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
