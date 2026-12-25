import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { onReadAfterNow } from "@/lib/query/read-after-now";

describe("onReadAfterNow", () => {
  it("does not count data the app writes into an entry while the read is out", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const queryClient = new QueryClient();
    const reads: Array<(value: string) => void> = [];
    const queryKey = ["read-after-now"];
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: () =>
        new Promise<string>((resolve) => {
          reads.push(resolve);
        }),
      initialData: "known",
      staleTime: Infinity,
    });
    onTestFinished(observer.subscribe(() => undefined));
    const onAnswer = vi.fn();
    const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
    onTestFinished(onReadAfterNow({ queryClient, queryHash, onAnswer }));
    const read = queryClient.invalidateQueries({ queryKey });

    queryClient.setQueryData(queryKey, "written by the app");
    // The answer is delivered on the next timer, with the query's observers.
    await vi.advanceTimersByTimeAsync(100);
    expect(onAnswer).not.toHaveBeenCalled();

    reads[0]?.("answered");
    await read;
    await vi.advanceTimersByTimeAsync(100);
    expect(onAnswer).toHaveBeenCalledOnce();
  });
});
