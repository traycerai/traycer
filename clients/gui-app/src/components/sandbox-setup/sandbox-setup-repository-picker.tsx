import { GitBranch, Plus } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useGithubRepositoriesQuery } from "@/hooks/sandbox-setup/use-github-repositories-query";
import type {
  SandboxSetupRepositoriesBlock,
  SandboxSetupRepositoriesEdit,
} from "@/hooks/sandbox-setup/use-sandbox-setup-repositories-edit";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { sandboxSetupRepositoryKey } from "./sandbox-setup-account";
import { SandboxSetupError } from "./sandbox-setup-cards";
import type { PlatformSetupSettings } from "./sandbox-setup-platforms";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

/** About a row: the next page is asked for before the list runs out. */
const nextPageMarginPx = 36;

/** Unread settings have none here: a failed read has its own line above. */
const blockedReasons: Readonly<
  Record<SandboxSetupRepositoriesBlock, string | null>
> = {
  unread: null,
  "no-script": "Set up a script first.",
  draft: "Save or undo your script changes first.",
};

/** "Add repository" and the list it opens. */
export function SandboxSetupRepositoryPicker(props: {
  readonly environmentId: string;
  readonly platforms: readonly PlatformSetupSettings[];
  readonly edit: SandboxSetupRepositoriesEdit;
  readonly addButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  const { environmentId, platforms, edit, addButtonRef } = props;
  const blockedReason =
    edit.blocked === null ? null : blockedReasons[edit.blocked];
  const reasonId = useId();
  const saving = edit.pendingKey !== null;
  return (
    <div className="ms-auto flex flex-wrap items-center justify-end gap-x-2">
      {blockedReason === null ? null : (
        <p id={reasonId} className="text-ui-xs text-muted-foreground">
          {blockedReason}
        </p>
      )}
      <Popover
        open={edit.surface?.kind === "add"}
        onOpenChange={(open) => edit.show(open ? { kind: "add" } : null)}
      >
        <PopoverTrigger asChild>
          <Button
            ref={addButtonRef}
            type="button"
            variant="ghost"
            size="sm"
            disabled={edit.blocked !== null}
            // Focusable while a change is saved: the picker or the Remove
            // dialog, dismissed meanwhile, leaves focus here.
            aria-disabled={saving || undefined}
            aria-busy={saving}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            aria-describedby={blockedReason === null ? undefined : reasonId}
          >
            {saving ? <SandboxSetupWorking /> : <Plus aria-hidden />}
            Add repository
          </Button>
        </PopoverTrigger>
        <PopoverContent
          layout="bare"
          align="end"
          aria-label="Add a repository"
          className="w-[min(90vw,20rem)]"
        >
          <RepositoryList
            environmentId={environmentId}
            platforms={platforms}
            edit={edit}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

function RepositoryList(props: {
  readonly environmentId: string;
  readonly platforms: readonly PlatformSetupSettings[];
  readonly edit: SandboxSetupRepositoriesEdit;
}) {
  const { edit } = props;
  const [search, setSearch] = useState("");
  const repositories = useGithubRepositoriesQuery(props.environmentId);
  const { hasNextPage, isFetching, isError, fetchNextPage } = repositories;
  const pane = useRef<HTMLDivElement>(null);

  function loadNearEnd() {
    const list = pane.current;
    // A failed page waits for its Retry rather than being asked for again.
    if (list === null || !hasNextPage || isFetching || isError) return;
    const left = list.scrollHeight - list.clientHeight - list.scrollTop;
    if (left <= nextPageMarginPx) void fetchNextPage({ cancelRefetch: false });
  }
  // A search can leave too few rows to scroll, with matches on later pages.
  useLayoutEffect(loadNearEnd);

  const approved = props.platforms.flatMap(({ settings }) =>
    settings.approved === null
      ? []
      : [
          new Set(
            settings.approved.repositories.map(sandboxSetupRepositoryKey),
          ),
        ],
  );
  const pages = repositories.data?.pages ?? [];
  const wanted = search.trim().toLowerCase();
  // A repository created between two reads can move another onto both pages.
  const read = new Map(
    pages
      .flatMap((page) => page.repositories)
      .map((repository) => [sandboxSetupRepositoryKey(repository), repository]),
  );
  const shown = [...read].filter(([key]) => key.includes(wanted));
  const reproposes = props.platforms.some(
    ({ settings }) => settings.approved !== null && settings.waiting.length > 0,
  );
  return (
    <>
      <Command
        label="Search repositories"
        variant="embedded"
        selection="flat"
        shouldFilter={false}
      >
        <CommandInput
          value={search}
          onValueChange={setSearch}
          placeholder="Search repositories"
        />
        <CommandList ref={pane} label="Repositories" onScroll={loadNearEnd}>
          {shown.length === 0 ? null : (
            <CommandGroup>
              {shown.map(([key, repository]) => {
                const included = approved.every((keys) => keys.has(key));
                return (
                  <CommandItem
                    key={key}
                    value={key}
                    data-checked={included}
                    aria-checked={included}
                    aria-busy={edit.pendingKey === key}
                    disabled={included || edit.pendingKey !== null}
                    onSelect={() => edit.write("add", repository)}
                  >
                    <GitBranch aria-hidden className="text-muted-foreground" />
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      {repository.owner}/{repository.repo}
                    </span>
                    {edit.pendingKey === key ? <SandboxSetupWorking /> : null}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          )}
          <ListStatus
            linked={pages.every((page) => page.linked)}
            loading={isFetching || (hasNextPage && !isError)}
            empty={shown.length === 0}
            searching={wanted !== ""}
            retry={
              isError
                ? () =>
                    void (pages.length === 0
                      ? repositories.refetch()
                      : fetchNextPage())
                : null
            }
          />
        </CommandList>
      </Command>
      <div className="flex flex-col items-start gap-1 border-t border-border/60 px-3 py-2">
        {edit.failure === null ? null : (
          <SandboxSetupError operation={edit.failure} />
        )}
        {reproposes ? (
          <p className="text-ui-xs text-muted-foreground">
            Waiting proposals will need proposing again.
          </p>
        ) : null}
        <Button
          type="button"
          variant="link"
          size="inline"
          onClick={() => navigateToSettingsSection("mcp-servers")}
        >
          Manage GitHub access
        </Button>
      </div>
    </>
  );
}

/** What stands under the rows: more on the way, a failed read, or why there are none. */
function ListStatus(props: {
  readonly linked: boolean;
  readonly loading: boolean;
  readonly empty: boolean;
  readonly searching: boolean;
  readonly retry: (() => void) | null;
}) {
  if (props.loading)
    return (
      <p role="status" aria-label="Loading" className="px-3 py-2">
        <SandboxSetupWorking />
      </p>
    );
  if (props.retry !== null)
    return (
      <div className="px-3 py-2">
        <TeamReadFailed
          message="Couldn't load repositories."
          onRetry={props.retry}
        />
      </div>
    );
  if (!props.empty) return null;
  return (
    <p role="status" className="px-3 py-2 text-ui-sm text-muted-foreground">
      {emptyText(props.linked, props.searching)}
    </p>
  );
}

function emptyText(linked: boolean, searching: boolean): string {
  if (!linked) return "Link your GitHub account to see repositories.";
  return searching
    ? "No matches"
    : "No repositories available. Check your access.";
}
