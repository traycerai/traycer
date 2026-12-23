import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  infiniteQueryOptions,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { cn } from "@/lib/utils";
import { SandboxSetupError, SetupCode } from "./sandbox-setup-cards";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

const maxLogPages = 4;

interface LogPageParam {
  readonly index: number;
  readonly before: string | null;
}

const lastPage: LogPageParam = { index: 0, before: null };

export function SandboxSetupLogDialog(props: {
  readonly environmentId: string;
  readonly buildId: string;
  readonly onClose: () => void;
}) {
  const { auth, userId } = useSandboxSetupIdentity();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Open log</DialogTitle>
        </DialogHeader>
        <SandboxSetupLog
          key={userId}
          auth={auth}
          userId={userId}
          environmentId={props.environmentId}
          buildId={props.buildId}
        />
      </DialogContent>
    </Dialog>
  );
}

function SandboxSetupLog({
  auth,
  userId,
  environmentId,
  buildId,
}: {
  readonly auth: AuthService | null;
  readonly userId: string | null;
  readonly environmentId: string;
  readonly buildId: string;
}) {
  // Each dialog owns its cursor chain independently of Settings refreshes.
  const traversal = useId();
  const queryClient = useQueryClient();
  // The server only gives older cursors. Keep the addresses, never the evicted text.
  const [cursors] = useState(() => new Map<number, string>());

  async function readPage({ index, before }: LogPageParam) {
    if (auth === null) throw new Error("Could not load setup.");
    const result = await auth.readSandboxSetupBuildLog(
      environmentId,
      buildId,
      before,
    );
    if (result.kind !== "ok") throw new Error("Could not load setup.");
    return { ...result.value, index };
  }

  const options = infiniteQueryOptions({
    queryKey: [
      "sandbox-setup-build-log",
      userId,
      environmentId,
      auth,
      buildId,
      traversal,
    ],
    meta: signInReadMeta(userId, null),
    initialPageParam: lastPage,
    queryFn: async ({ pageParam, signal }) => {
      const page = await readPage(pageParam);
      // A read cancelled for a fresh tail writes nothing into its new chain.
      if (pageParam.before !== null && !signal.aborted)
        cursors.set(pageParam.index, pageParam.before);
      return page;
    },
    getNextPageParam: (page) =>
      page.before === null
        ? null
        : { index: page.index + 1, before: page.before },
    getPreviousPageParam: (page) => {
      const index = page.index - 1;
      const before = cursors.get(index);
      return before === undefined ? null : { index, before };
    },
    maxPages: maxLogPages,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  const query = useInfiniteQuery(options);
  const scroll = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ index: number; offset: number } | null>(null);
  const scrollPosition = useRef(0);
  const mountedPage = useRef(false);
  const tailInFlight = useRef(false);
  const tailRefresh = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async () => {
      const page = await readPage(lastPage);
      if (scroll.current === null) return;
      // A fresh tail starts a new cursor chain only once it is available. A
      // read of the old chain still out is cancelled, so it replaces nothing.
      void queryClient.cancelQueries({
        queryKey: options.queryKey,
        exact: true,
      });
      anchor.current = null;
      mountedPage.current = false;
      cursors.clear();
      queryClient.setQueryData(options.queryKey, {
        pages: [page],
        pageParams: [lastPage],
      });
    },
    onSettled: () => {
      tailInFlight.current = false;
    },
  });
  const pages = query.data?.pages;
  const newest = pages?.[0];
  const oldest = pages?.at(-1);
  const canLoadNewer = newest !== undefined && newest.index > 0;

  useLayoutEffect(() => {
    const pane = scroll.current;
    if (pane === null || pages === undefined) return;
    if (!mountedPage.current) {
      pane.scrollTop = pane.scrollHeight;
      mountedPage.current = true;
    } else if (anchor.current !== null) {
      const page = pane.querySelector<HTMLElement>(
        `[data-log-page="${anchor.current.index}"]`,
      );
      if (page !== null) {
        pane.scrollTop = page.offsetTop - anchor.current.offset;
      }
    }
    anchor.current = null;
    scrollPosition.current = pane.scrollTop;
  }, [pages]);

  function loadAtEdge(pane: HTMLDivElement, direction: "older" | "newer") {
    if (query.isFetching || tailInFlight.current) return;
    const edge = direction === "older" ? oldest : newest;
    if (edge === undefined) return;
    if (direction === "older") {
      if (!query.hasNextPage || pane.scrollTop > 0) return;
    } else if (
      !canLoadNewer ||
      pane.scrollHeight - pane.clientHeight - pane.scrollTop > 1
    )
      return;
    if (direction === "newer" && edge.index === 1) {
      tailInFlight.current = true;
      tailRefresh.mutate();
      return;
    }
    if (tailRefresh.isError) tailRefresh.reset();
    const page = pane.querySelector<HTMLElement>(
      `[data-log-page="${edge.index}"]`,
    );
    if (page !== null) {
      anchor.current = {
        index: edge.index,
        offset: page.offsetTop - pane.scrollTop,
      };
    }
    if (direction === "older")
      void query.fetchNextPage({ cancelRefetch: false });
    else void query.fetchPreviousPage({ cancelRefetch: false });
  }

  const canPage = query.hasNextPage || canLoadNewer;
  return (
    <>
      {query.isError || tailRefresh.isError ? (
        <SandboxSetupError operation="load" />
      ) : null}
      {query.isPending || query.isFetching || tailRefresh.isPending ? (
        <SandboxSetupWorking />
      ) : null}
      {/* A semantic scroll region handles paging keys and wheel gestures at its edges. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={scroll}
        className={cn(
          "max-h-[60dvh] min-w-0 overflow-auto [overflow-anchor:none]",
          canPage && "h-[60dvh]",
        )}
        role="region"
        aria-label="Open log"
        // A scrollable region needs a tab stop even in browsers without automatic scroll focus.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        onScroll={(event) => {
          const pane = event.currentTarget;
          const previous = scrollPosition.current;
          scrollPosition.current = pane.scrollTop;
          if (pane.scrollTop !== previous)
            loadAtEdge(pane, pane.scrollTop < previous ? "older" : "newer");
        }}
        onWheel={(event) => {
          if (event.deltaY !== 0)
            loadAtEdge(
              event.currentTarget,
              event.deltaY < 0 ? "older" : "newer",
            );
        }}
        onKeyDown={(event) => {
          if (["Home", "ArrowUp", "PageUp"].includes(event.key))
            loadAtEdge(event.currentTarget, "older");
          if (["End", "ArrowDown", "PageDown"].includes(event.key))
            loadAtEdge(event.currentTarget, "newer");
        }}
      >
        {pages === undefined ? null : (
          <div className={cn("relative", canPage && "min-h-[calc(100%+1lh)]")}>
            <SetupCode>
              {pages.toReversed().map((page) => (
                <span key={page.index} data-log-page={page.index}>
                  {page.text}
                </span>
              ))}
            </SetupCode>
            {newest?.detail ? <SetupCode>{newest.detail}</SetupCode> : null}
          </div>
        )}
      </div>
    </>
  );
}
