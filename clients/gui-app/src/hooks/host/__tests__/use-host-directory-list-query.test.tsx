import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";

interface DirectoryListener {
  (): void;
}

const directoryRef = vi.hoisted(() => ({
  value: null as {
    list(): Promise<readonly HostDirectoryEntry[]>;
    onChange(listener: DirectoryListener): { dispose(): void };
  } | null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    directoryRef.value === null ? null : { directory: directoryRef.value },
}));

import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";

/**
 * Fake directory whose `onChange` listeners the test fires by hand, standing
 * in for `HostDirectoryService`'s emit (local-host change or registry poll).
 */
function makeDirectory(entries: readonly HostDirectoryEntry[]) {
  const listeners = new Set<DirectoryListener>();
  let current = entries;
  const list = vi.fn(() => Promise.resolve(current));
  return {
    directory: {
      list,
      onChange: (listener: DirectoryListener) => {
        listeners.add(listener);
        return {
          dispose: () => {
            listeners.delete(listener);
          },
        };
      },
    },
    list,
    listenerCount: () => listeners.size,
    emit: (next: readonly HostDirectoryEntry[]) => {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

function wrapper(queryClient: QueryClient) {
  return function Wrapper(props: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

afterEach(() => {
  cleanup();
  directoryRef.value = null;
});

describe("useHostDirectoryList", () => {
  it("keeps the previous entries visible across a directory emit instead of blanking to undefined", async () => {
    // Keep entries while refetching. An undefined frame sends reachability
    // back to checking and unmounts the terminal on a directory poll.
    const fake = makeDirectory([mockRemoteHostEntry]);
    directoryRef.value = fake.directory;
    const queryClient = makeQueryClient();

    const observed: Array<readonly HostDirectoryEntry[] | undefined> = [];
    const rendered = renderHook(
      () => {
        const query = useHostDirectoryList();
        observed.push(query.data);
        return query;
      },
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => {
      expect(rendered.result.current.data).toHaveLength(1);
    });
    const rendersBeforeEmit = observed.length;

    fake.emit([mockRemoteHostEntry, { ...mockRemoteHostEntry, hostId: "b" }]);

    await waitFor(() => {
      expect(rendered.result.current.data).toHaveLength(2);
    });

    expect(observed.slice(rendersBeforeEmit)).not.toContain(undefined);
  });

  it("refetches through the SAME cache entry on a directory emit rather than accumulating keys", async () => {
    const fake = makeDirectory([mockRemoteHostEntry]);
    directoryRef.value = fake.directory;
    const queryClient = makeQueryClient();

    const rendered = renderHook(() => useHostDirectoryList(), {
      wrapper: wrapper(queryClient),
    });
    await waitFor(() => {
      expect(rendered.result.current.data).toHaveLength(1);
    });
    expect(fake.list).toHaveBeenCalledTimes(1);

    fake.emit([{ ...mockRemoteHostEntry, label: "Renamed" }]);
    await waitFor(() => {
      // A permanently stale list would also avoid undefined frames.
      expect(rendered.result.current.data?.[0]?.label).toBe("Renamed");
    });
    expect(fake.list).toHaveBeenCalledTimes(2);

    fake.emit([{ ...mockRemoteHostEntry, label: "Renamed twice" }]);
    await waitFor(() => {
      expect(rendered.result.current.data?.[0]?.label).toBe("Renamed twice");
    });

    const hostPickerEntries = queryClient
      .getQueryCache()
      .getAll()
      .filter((entry) => entry.queryKey[0] === "host-picker");
    expect(hostPickerEntries).toHaveLength(1);
  });

  it("refetches once per emit for every mounted reader, for as long as any is mounted", async () => {
    const fake = makeDirectory([mockRemoteHostEntry]);
    directoryRef.value = fake.directory;
    const queryClient = makeQueryClient();
    const mountReader = () =>
      renderHook(() => useHostDirectoryList(), {
        wrapper: wrapper(queryClient),
      });
    const first = mountReader();
    const second = mountReader();
    const third = mountReader();
    const labelOf = (reader: typeof first) =>
      reader.result.current.data?.[0]?.label;
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
      expect(labelOf(third)).toBe(mockRemoteHostEntry.label);
    });
    fake.list.mockClear();

    fake.emit([{ ...mockRemoteHostEntry, label: "Renamed" }]);
    await waitFor(() => {
      expect([first, second, third].map(labelOf)).toEqual([
        "Renamed",
        "Renamed",
        "Renamed",
      ]);
    });
    expect(fake.list).toHaveBeenCalledTimes(1);

    first.unmount();
    fake.emit([{ ...mockRemoteHostEntry, label: "Renamed again" }]);
    await waitFor(() => {
      expect([second, third].map(labelOf)).toEqual([
        "Renamed again",
        "Renamed again",
      ]);
    });

    second.unmount();
    third.unmount();
    expect(fake.listenerCount()).toBe(0);
  });
});
