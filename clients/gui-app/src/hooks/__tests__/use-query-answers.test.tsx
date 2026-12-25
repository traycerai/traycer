import { act, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  defaultScheduler,
  notifyManager,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { expect, it, onTestFinished } from "vitest";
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

  await waitFor(() => {
    expect(result.current.list.data).toBe("old");
  });
  expect(answeredSince(result.current.answers, asked)).toBe(false);
});

it("is told of an answer, and of no other step of a read", async () => {
  const queries = new QueryClient();
  const reads: PromiseWithResolvers<string>[] = [];
  const options = queryOptions({
    queryKey: ["switch-list"],
    queryFn: () => {
      const read = Promise.withResolvers<string>();
      reads.push(read);
      return read.promise;
    },
  });
  queries.setQueryData(options.queryKey, "before");
  const { result } = renderHook(() => useQueryAnswers(options.queryKey), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queries}>{children}</QueryClientProvider>
    ),
  });
  const before = result.current.answers;
  // The hook is the entry's only reader, so every notice is one of its own.
  const notices: (() => void)[] = [];
  notifyManager.setScheduler((notice) => notices.push(notice));
  onTestFinished(() => notifyManager.setScheduler(defaultScheduler));

  const answered = queries.fetchQuery(options);
  expect(reads).toHaveLength(1);
  expect(notices).toHaveLength(0);
  reads[0].resolve("after");
  await answered;
  expect(notices).toHaveLength(1);
  act(() => notices.forEach((notice) => notice()));

  expect(result.current.answers).toBe(before + 1);
});
