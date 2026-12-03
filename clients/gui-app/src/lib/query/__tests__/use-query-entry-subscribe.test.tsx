import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { act, render, renderHook } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useQueryEntrySubscribe } from "../use-query-entry-subscribe";
import { hashAppQueryKey } from "../query-key-hash";
import { useHostStatusReading } from "@/components/settings/host-scope/use-host-read-refusal";
import { queryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";

describe("useQueryEntrySubscribe", () => {
  it("only notifies for query-level events on its own app-hashed entry", async () => {
    class Service {}
    const service = new Service();
    const client = new QueryClient({
      defaultOptions: { queries: { queryKeyHashFn: hashAppQueryKey } },
    });
    const key = ["service", service];
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useQueryEntrySubscribe(key), {
      wrapper,
    });
    const changed = vi.fn();
    const unsubscribe = result.current(changed);
    client.setQueryData(queryOptions({ queryKey: ["other"] }).queryKey, 1);
    client.setQueryData(
      queryOptions({ queryKey: ["service", new Service()] }).queryKey,
      1,
    );
    expect(changed).not.toHaveBeenCalled();
    client.setQueryData(key, 1);
    expect(changed).toHaveBeenCalledTimes(2);
    changed.mockClear();
    const observer = new QueryObserver(client, {
      queryKey: key,
      enabled: false,
    });
    const stop = observer.subscribe(() => undefined);
    expect(changed).not.toHaveBeenCalled();
    let resolve!: (value: number) => void;
    const pending = client.fetchQuery(
      queryOptions({
        queryKey: key,
        queryFn: () =>
          new Promise<number>((done) => {
            resolve = done;
          }),
      }),
    );
    expect(changed).toHaveBeenCalledTimes(1);
    resolve(2);
    await pending;
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
    unsubscribe();
  });

  it("does not subscribe for null", () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useQueryEntrySubscribe(null), {
      wrapper,
    });
    const changed = vi.fn();
    const unsubscribe = result.current(changed);
    client.setQueryData(queryOptions({ queryKey: ["other"] }).queryKey, 1);
    expect(changed).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("does not schedule a status reader when a child builds another query", () => {
    const client = new QueryClient();
    const key = queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
      "host",
      "environment.status",
      {},
    );
    client.setQueryData(key, {});
    const cache = client.getQueryCache();
    const originalSubscribe = cache.subscribe.bind(cache);
    let suppress = false;
    vi.spyOn(cache, "subscribe").mockImplementation((listener) =>
      originalSubscribe((event) => {
        if (!suppress) listener(event);
      }),
    );
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    let showChild!: () => void;
    let parentRenders = 0;
    let rendersDuringChild = 0;
    function Child() {
      const [show, setShow] = useState(false);
      showChild = () => setShow(true);
      return show ? <NewQuery /> : null;
    }
    function NewQuery() {
      const before = parentRenders;
      useQuery(
        queryOptions({
          queryKey: ["new-child"],
          queryFn: () => Promise.resolve(1),
          enabled: false,
        }),
      );
      rendersDuringChild += parentRenders - before;
      return null;
    }
    function Parent() {
      parentRenders++;
      useHostStatusReading("host");
      return <Child />;
    }
    const view = render(
      <QueryClientProvider client={client}>
        <Parent />
      </QueryClientProvider>,
    );
    suppress = true;
    const query = cache.find({ queryKey: key });
    if (!query) throw new Error("missing status query");
    query.setState({ fetchStatus: "fetching" });
    suppress = false;
    act(() => showChild());
    expect(rendersDuringChild).toBe(0);
    expect(parentRenders).toBe(1);
    expect(errors.mock.calls.flat().join(" ")).not.toContain(
      "Cannot update a component",
    );
    view.unmount();
    errors.mockRestore();
  });
});
