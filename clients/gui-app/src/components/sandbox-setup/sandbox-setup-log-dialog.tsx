import { useLayoutEffect, useRef } from "react";
import { infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useSandboxSetupIdentity } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { SandboxSetupError, SetupCode } from "./sandbox-setup-cards";
import { SandboxSetupWorking } from "./sandbox-setup-version-card";

export function SandboxSetupLogDialog(props: {
  readonly environmentId: string;
  readonly buildId: string;
  readonly onClose: () => void;
}) {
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
        <SandboxSetupLog {...props} />
      </DialogContent>
    </Dialog>
  );
}

function SandboxSetupLog({
  environmentId,
  buildId,
}: {
  readonly environmentId: string;
  readonly buildId: string;
}) {
  const { auth, userId } = useSandboxSetupIdentity();
  const {
    data,
    fetchNextPage,
    hasNextPage,
    isError,
    isFetching,
    isFetchingNextPage,
    isPending,
  } = useInfiniteQuery(
    infiniteQueryOptions({
      queryKey: [
        ...sandboxSetupQueryKeys.environment(userId, environmentId),
        auth,
        "build-log",
        buildId,
      ],
      initialPageParam: null as string | null,
      queryFn: async ({ pageParam }) => {
        if (auth === null) throw new Error("Could not load setup.");
        const result = await auth.readSandboxSetupBuildLog(
          environmentId,
          buildId,
          pageParam,
        );
        if (result.kind !== "ok") throw new Error("Could not load setup.");
        return result.value;
      },
      getNextPageParam: (page) => page.before,
      gcTime: 0,
      refetchOnWindowFocus: false,
      retry: false,
    }),
  );
  const scroll = useRef<HTMLDivElement>(null);
  const laidOutPages = useRef(0);
  const heightBeforePage = useRef(0);
  const pageCount = data?.pages.length ?? 0;
  useLayoutEffect(() => {
    const pane = scroll.current;
    if (pane === null || pageCount === laidOutPages.current) return;
    if (laidOutPages.current === 0) pane.scrollTop = pane.scrollHeight;
    else pane.scrollTop += pane.scrollHeight - heightBeforePage.current;
    laidOutPages.current = pageCount;
    if (
      hasNextPage &&
      !isFetching &&
      pane.clientHeight > 0 &&
      pane.scrollHeight <= pane.clientHeight
    ) {
      heightBeforePage.current = pane.scrollHeight;
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [fetchNextPage, hasNextPage, isFetching, pageCount]);

  const first = data?.pages[0];
  const text =
    data?.pages
      .toReversed()
      .map((page) => page.text)
      .join("") ?? "";
  return (
    <>
      {isError ? <SandboxSetupError operation="load" /> : null}
      {isPending || isFetchingNextPage ? <SandboxSetupWorking /> : null}
      <div
        ref={scroll}
        className="max-h-[60dvh] min-w-0 overflow-auto [overflow-anchor:none]"
        role="region"
        aria-label="Open log"
        onScroll={(event) => {
          const pane = event.currentTarget;
          if (!hasNextPage || isFetching || pane.scrollTop > 0) return;
          heightBeforePage.current = pane.scrollHeight;
          void fetchNextPage({ cancelRefetch: false });
        }}
      >
        {first === undefined ? null : <SetupCode>{text}</SetupCode>}
        {first?.detail ? <SetupCode>{first.detail}</SetupCode> : null}
      </div>
    </>
  );
}
