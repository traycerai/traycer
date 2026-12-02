import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { QueryFunctionContext } from "@tanstack/react-query";
import type {
  AuthEra,
  RequestContextListener,
} from "@traycer-clients/shared/auth/request-context-provider";
import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  signInReadMeta,
  subscribeSignInReadsReask,
  type SignInEras,
} from "@/lib/auth/sign-in-moves";

type Signal = "change" | "bearer" | "verified";

function signalSource(): {
  auth: SignInEras;
  move: (signal: Signal) => void;
} {
  let era: AuthEra = { identity: "viewer", credentialGeneration: 1 };
  const changes = new Set<RequestContextListener>();
  const bearerRotations = new Set<() => void>();
  const verifications = new Set<(nextEra: AuthEra) => void>();
  return {
    auth: {
      currentAuthEra: () => era,
      getRequestContextProvider: () => ({
        onChange: (listener) => {
          changes.add(listener);
          return () => changes.delete(listener);
        },
        onBearerRotated: (listener) => {
          bearerRotations.add(listener);
          return () => bearerRotations.delete(listener);
        },
        onSessionVerified: (listener) => {
          verifications.add(listener);
          return () => verifications.delete(listener);
        },
      }),
    },
    move: (signal) => {
      era = {
        identity: "viewer",
        credentialGeneration: era.credentialGeneration + 1,
      };
      if (signal === "change") {
        for (const listener of [...changes]) listener(null, era);
      } else if (signal === "bearer") {
        for (const listener of [...bearerRotations]) listener();
      } else {
        for (const listener of [...verifications]) listener(era);
      }
    },
  };
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        retry: false,
        gcTime: Infinity,
      },
    },
  });
}

describe("sign-in read re-asking", () => {
  let queryClient: QueryClient | null = null;
  let unsubscribe: (() => void) | null = null;
  let observerCleanup: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of observerCleanup) cleanup();
    observerCleanup = [];
    unsubscribe?.();
    unsubscribe = null;
    queryClient?.clear();
    queryClient = null;
  });

  function install(): { auth: SignInEras; move: (signal: Signal) => void } {
    queryClient = newQueryClient();
    const source = signalSource();
    unsubscribe = subscribeSignInReadsReask({
      auth: source.auth,
      queryClient,
    });
    return source;
  }

  function observe<TData>(options: {
    readonly queryKey: readonly unknown[];
    readonly queryFn: (context: QueryFunctionContext) => Promise<TData>;
    readonly meta?: Record<string, unknown>;
  }): QueryObserver<TData> {
    if (queryClient === null) throw new Error("query client not installed");
    const observer = new QueryObserver(queryClient, {
      ...options,
      queryKeyHashFn: hashAppQueryKey,
      retry: false,
    });
    observerCleanup.push(observer.subscribe(() => undefined));
    return observer;
  }

  it.each(["change", "bearer", "verified"] as const)(
    "re-reads an active errored read when %s moves the sign-in",
    async (signal) => {
      const { move } = install();
      let reads = 0;
      const observer = observe({
        queryKey: ["auth", "errored", signal],
        meta: signInReadMeta("viewer", null),
        queryFn: () => {
          reads += 1;
          return Promise.reject(new Error("refused"));
        },
      });

      await observer.refetch();
      expect(reads).toBe(1);
      move(signal);
      await waitFor(() => expect(reads).toBe(2));
      expect(observer.getCurrentResult().status).toBe("error");
    },
  );

  it("leaves an in-flight read live and re-asks once if it fails after a move", async () => {
    const { move } = install();
    const firstRead = Promise.withResolvers<string>();
    const signals: AbortSignal[] = [];
    let reads = 0;
    const observer = observe({
      queryKey: ["auth", "in-flight"],
      meta: signInReadMeta("viewer", null),
      queryFn: ({ signal }) => {
        reads += 1;
        signals.push(signal);
        return reads === 1 ? firstRead.promise : Promise.resolve("new sign-in");
      },
    });

    const oldAwaiter = observer.refetch().catch(() => undefined);
    await waitFor(() => expect(reads).toBe(1));
    move("bearer");
    expect(signals[0]?.aborted).toBe(false);
    firstRead.reject(new Error("refused under the old sign-in"));
    await oldAwaiter;
    await waitFor(() =>
      expect(observer.getCurrentResult().data).toBe("new sign-in"),
    );
    expect(signals[0]?.aborted).toBe(false);
    expect(reads).toBe(2);
  });

  it("leaves an in-flight read live and does not re-ask if it succeeds after a move", async () => {
    const { move } = install();
    const firstRead = Promise.withResolvers<string>();
    const sent: { signal: AbortSignal | null } = { signal: null };
    let reads = 0;
    const observer = observe({
      queryKey: ["auth", "in-flight-success"],
      meta: signInReadMeta("viewer", null),
      queryFn: ({ signal: readSignal }) => {
        reads += 1;
        sent.signal = readSignal;
        return firstRead.promise;
      },
    });

    const awaiter = observer.refetch();
    await waitFor(() => expect(reads).toBe(1));
    move("verified");
    expect(sent.signal?.aborted).toBe(false);
    firstRead.resolve("current sign-in");
    await awaiter;
    await waitFor(() =>
      expect(observer.getCurrentResult()).toMatchObject({
        status: "success",
        data: "current sign-in",
      }),
    );
    expect(sent.signal?.aborted).toBe(false);
    expect(reads).toBe(1);
  });

  it("keeps an in-flight read's mark across a manual success write", async () => {
    const { move } = install();
    const queryKey = ["auth", "manual-write-in-flight"] as const;
    const firstRead = Promise.withResolvers<string>();
    let reads = 0;
    const observer = observe({
      queryKey,
      meta: signInReadMeta("viewer", null),
      queryFn: () => {
        reads += 1;
        return reads === 1 ? firstRead.promise : Promise.resolve("recovered");
      },
    });

    const oldAwaiter = observer.refetch();
    await waitFor(() => expect(reads).toBe(1));
    if (queryClient === null) throw new Error("query client not installed");
    queryClient.setQueryData(queryKey, "manual value");
    move("bearer");
    firstRead.reject(new Error("refused under the old bearer"));
    await oldAwaiter;

    await waitFor(() =>
      expect(observer.getCurrentResult().data).toBe("recovered"),
    );
    expect(reads).toBe(2);
  });

  it("re-reads a failure answer selected by the query's failedAnswer predicate", async () => {
    const { move } = install();
    let reads = 0;
    const observer = observe({
      queryKey: ["auth", "held-failure"],
      meta: signInReadMeta(
        "viewer",
        (answer: { readonly kind: string }) => answer.kind === "unauthorized",
      ),
      queryFn: () => {
        reads += 1;
        return Promise.resolve(
          reads === 1 ? { kind: "unauthorized" } : { kind: "ok" },
        );
      },
    });

    await observer.refetch();
    expect(observer.getCurrentResult().data).toEqual({ kind: "unauthorized" });
    move("verified");
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() =>
      expect(observer.getCurrentResult().data).toEqual({ kind: "ok" }),
    );
  });

  it("leaves unmarked, other-viewer, inactive and settled-success queries alone", async () => {
    const { move } = install();
    const reads = new Map<string, number>();
    const countRead = (name: string): Promise<never> => {
      reads.set(name, (reads.get(name) ?? 0) + 1);
      return Promise.reject(new Error("refused"));
    };
    const unmarked = observe({
      queryKey: ["auth", "unmarked"],
      queryFn: () => countRead("unmarked"),
    });
    const otherViewer = observe({
      queryKey: ["auth", "other-viewer"],
      meta: signInReadMeta("someone-else", null),
      queryFn: () => countRead("other-viewer"),
    });
    await waitFor(() => {
      expect(unmarked.getCurrentResult().status).toBe("error");
      expect(otherViewer.getCurrentResult().status).toBe("error");
    });

    if (queryClient === null) throw new Error("query client not installed");
    await expect(
      queryClient.fetchQuery({
        queryKey: ["auth", "inactive"],
        queryKeyHashFn: hashAppQueryKey,
        meta: signInReadMeta("viewer", null),
        retry: false,
        queryFn: () => countRead("inactive"),
      }),
    ).rejects.toThrow("refused");
    const settled = observe({
      queryKey: ["auth", "settled-success"],
      meta: signInReadMeta("viewer", null),
      queryFn: () => {
        reads.set("settled-success", (reads.get("settled-success") ?? 0) + 1);
        return Promise.resolve("current");
      },
    });
    await waitFor(() =>
      expect(settled.getCurrentResult().status).toBe("success"),
    );

    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .find((query) => query.queryKey[1] === "other-viewer")?.meta,
    ).toMatchObject({ signInReadOf: "someone-else" });
    expect(reads).toEqual(
      new Map([
        ["unmarked", 1],
        ["other-viewer", 1],
        ["inactive", 1],
        ["settled-success", 1],
      ]),
    );
    move("change");
    await Promise.resolve();
    expect(reads).toEqual(
      new Map([
        ["unmarked", 1],
        ["other-viewer", 1],
        ["inactive", 1],
        ["settled-success", 1],
      ]),
    );
    expect(settled.getCurrentResult().data).toBe("current");
  });
});
