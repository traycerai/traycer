import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  GITLAB_PROJECTS_COPY as COPY,
  gitlabLeftLine,
} from "@traycer/protocol/environment/gitlab-project-words";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useGitlabProjectsLeftQuery } from "@/hooks/environment/use-gitlab-projects";
import {
  GitlabProjectsWindow,
  GitlabProjectsWindowFooter,
} from "./gitlab-projects-window";
import { TeamReadFailed } from "./team-read-failed";

/** How close to the end the next page is asked for. */
const NEXT_PAGE_MARGIN_PX = 200;

/** The projects a connection has no room for. */
export function GitlabLeftProjectsDialog(props: {
  readonly environmentId: string;
  readonly left: { readonly total: number; readonly connected: number };
  readonly opener: HTMLButtonElement;
  readonly onClose: () => void;
}): ReactNode {
  const [search, setSearch] = useState("");
  return (
    <GitlabProjectsWindow
      title={gitlabLeftLine(props.left)}
      opener={props.opener}
      busy={false}
      onClose={props.onClose}
    >
      <div className="flex min-h-0 flex-col divide-y overflow-hidden rounded-lg border">
        <div className="px-3 py-2">
          <Input
            type="search"
            aria-label={COPY.searchLabel}
            placeholder={COPY.searchLabel}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <LeftProjects environmentId={props.environmentId} search={search} />
      </div>
      <GitlabProjectsWindowFooter>
        <Button type="button" variant="outline" onClick={props.onClose}>
          Close
        </Button>
      </GitlabProjectsWindowFooter>
    </GitlabProjectsWindow>
  );
}

function LeftProjects(props: {
  readonly environmentId: string;
  readonly search: string;
}): ReactNode {
  const left = useGitlabProjectsLeftQuery(props.environmentId, props.search);
  const { data, hasNextPage, isFetching, isError, fetchNextPage } = left;
  const list = useRef<HTMLUListElement>(null);
  function loadNearEnd(): void {
    const pane = list.current;
    // A failed page waits for its Retry rather than being asked for again.
    if (pane === null || !hasNextPage || isFetching || isError) return;
    const below = pane.scrollHeight - pane.clientHeight - pane.scrollTop;
    if (below <= NEXT_PAGE_MARGIN_PX)
      void fetchNextPage({ cancelRefetch: false });
  }
  // A page can be too short to scroll.
  useLayoutEffect(loadNearEnd);
  const projects = data?.pages.flatMap((page) => page.projects) ?? [];
  let foot: ReactNode = null;
  if (isError)
    foot = (
      <TeamReadFailed
        message={COPY.unread}
        onRetry={() =>
          void (data === undefined ? left.refetch() : fetchNextPage())
        }
      />
    );
  else if (isFetching) foot = <MutedAgentSpinner />;
  else if (projects.length === 0)
    foot = (
      <p role="status" className="text-ui-sm text-muted-foreground">
        {COPY.noMatch(null)}
      </p>
    );
  return (
    <>
      {projects.length === 0 ? null : (
        <ul
          ref={list}
          onScroll={loadNearEnd}
          className="min-h-11 divide-y overflow-y-auto overscroll-contain max-h-72"
        >
          {projects.map(({ id, name }) => (
            <li key={id} className="px-3.5 py-2.5 text-ui-sm wrap-anywhere">
              {name}
            </li>
          ))}
        </ul>
      )}
      {foot === null ? null : <div className="px-3.5 py-2.5">{foot}</div>}
    </>
  );
}
