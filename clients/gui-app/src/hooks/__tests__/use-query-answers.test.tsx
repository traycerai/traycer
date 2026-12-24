import { act, renderHook } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { expect, it } from "vitest";
import { answeredSince, useQueryAnswers } from "@/hooks/use-query-answers";

it("does not take a read that had just answered for one asked after the question", async () => {
  const queries = new QueryClient();
  const reads: PromiseWithResolvers<string>[] = [];
  const options = queryOptions({
    queryKey: ["switch-list"],
    queryFn: () => {
      const read = Promise.withResolvers<string>();
      reads.push(read);
      return read.promise;
    },
    initialData: "before",
    staleTime: Infinity,
  });
  const { queryKey } = options;
  const { result } = renderHook(
    () => ({
      list: useQuery(options),
      answers: useQueryAnswers(queryKey),
    }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queries}>{children}</QueryClientProvider>
      ),
    },
  );
  act(() => {
    void result.current.list.refetch();
  });
  expect(reads).toHaveLength(1);

  const asked = await act(async () => {
    // Answered, and not yet written to the cache.
    reads[0].resolve("old");
    await Promise.resolve();
    return result.current.answers.ask(() => Promise.resolve());
  });

  await act(() => queries.getQueryCache().find({ queryKey })?.promise);
  expect(result.current.list.data).toBe("old");
  expect(answeredSince(result.current.answers, asked)).toBe(false);
});
