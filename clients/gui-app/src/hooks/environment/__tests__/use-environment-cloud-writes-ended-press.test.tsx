import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewHeldEntry } from "@traycer-clients/shared/environment/environment-review";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => ({
    environmentId: "env-personal",
    resolved: true,
    retry: () => undefined,
  }),
}));

import { useEnvironmentUndoMutation } from "@/hooks/environment/use-environment-undo-mutation";
import { useEnvironmentReviewHeldApplyMutation } from "@/hooks/environment/use-environment-review-held-apply-mutation";

const HOST_ID = "host-1";
const UNDO_FALLBACK = "Couldn't undo.";
const APPLY_FALLBACK = "Couldn't apply that choice.";

const HELD: ReviewHeldEntry = {
  entryId: "held-1",
  reason: "needs_review",
  kind: "variable",
  key: "KEY",
  os: "any",
  hostId: null,
  heldAt: 1,
  command: null,
  event: null,
  description: null,
  harness: null,
  value: null,
  op: "delete",
  heldRevision: 1,
  liveRevision: null,
};

interface Write {
  readonly name: string;
  readonly fallback: string;
  readonly render: (
    wrapper: (props: { readonly children: ReactNode }) => ReactNode,
  ) => {
    readonly result: {
      readonly current: {
        readonly mutate: () => void;
        readonly error: unknown;
      };
    };
  };
}

function renderUndo(wrapper: Parameters<Write["render"]>[0]) {
  const { result } = renderHook(
    () => {
      const mutation = useEnvironmentUndoMutation();
      return {
        mutate: () =>
          mutation.mutate({
            noticeId: JSON.stringify([1, "variable", "KEY", null]),
          }),
        error: mutation.error,
      };
    },
    { wrapper },
  );
  return { result };
}

function renderHeldApply(wrapper: Parameters<Write["render"]>[0]) {
  const { result } = renderHook(
    () => {
      const mutation = useEnvironmentReviewHeldApplyMutation([HELD]);
      return {
        mutate: () =>
          mutation.mutate({ heldId: HELD.entryId, choice: "discard" }),
        error: mutation.error,
      };
    },
    { wrapper },
  );
  return { result };
}

const WRITES: readonly Write[] = [
  { name: "an undo", fallback: UNDO_FALLBACK, render: renderUndo },
  { name: "a held apply", fallback: APPLY_FALLBACK, render: renderHeldApply },
];

let signIn: RealSignInBinding | null = null;
let queryClient: QueryClient | null = null;
const authnRequests: string[] = [];

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

function mutationState() {
  return queryClient?.getMutationCache().getAll()[0]?.state;
}

beforeEach(() => {
  toast.dismiss();
  authnRequests.length = 0;
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  signIn?.dispose();
  signIn = null;
  queryClient = null;
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
});

async function mountPressedOffline(write: Write) {
  signIn = await createRealSignInBinding();
  bound.binding = signIn.binding;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClient = client;
  const profileFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (input: string | URL, init: RequestInit | undefined) => {
      if (!String(input).includes("/environments/"))
        return profileFetch(input, init);
      authnRequests.push(
        `${new Headers(init?.headers).get("Authorization") ?? ""} ${String(input)}`,
      );
      return Promise.resolve(new Response("{}", { status: 500 }));
    },
  );
  const { result } = write.render((props) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  ));
  onlineManager.setOnline(false);
  act(() => result.current.mutate());
  await waitFor(() => expect(mutationState()?.isPaused).toBe(true));
  return { signIn, result };
}

describe.each(WRITES)(
  "$name pressed on one sign-in and run after it ended",
  (write) => {
    it("sends no authn request as another account, and says nothing", async () => {
      const { signIn: held, result } = await mountPressedOffline(write);
      await held.switchTo("user-b");
      onlineManager.setOnline(true);

      await waitFor(() => expect(mutationState()?.status).toBe("error"));
      expect(authnRequests).toEqual([]);
      expect(storedToastTitles()).toEqual([]);
      const error = result.current.error;
      expect(error).toBeInstanceOf(SettingsSaveSignInEndedError);
      if (!(error instanceof HostRpcError)) throw new Error("not a host error");
      expect(hostWriteFailureOutcome(error, HOST_ID)).toBe("not-sent");
    });

    it("sends no authn request as the same account signed in again, and says its fallback", async () => {
      const { signIn: held } = await mountPressedOffline(write);
      await held.reenter();
      onlineManager.setOnline(true);

      await waitFor(() => expect(mutationState()?.status).toBe("error"));
      expect(authnRequests).toEqual([]);
      expect(storedToastTitles()).toEqual([write.fallback]);
    });

    it("still sends after a token rotation of the same sign-in", async () => {
      const { signIn: held } = await mountPressedOffline(write);
      vi.stubGlobal("fetch", (input: string | URL) => {
        if (String(input).endsWith("/api/v3/auth/refresh"))
          return Promise.resolve(
            Response.json({
              token: "rotated-a",
              refreshToken: "rotated-a-refresh",
            }),
          );
        authnRequests.push(String(input));
        return Promise.resolve(new Response("{}", { status: 500 }));
      });
      const rotation = await held.runnerHost.tokenStore.rotate({
        token: "token-a",
        userId: "user-a",
      });
      expect(rotation.outcome).toBe("applied");
      onlineManager.setOnline(true);

      await waitFor(() => expect(authnRequests.length).toBeGreaterThan(0));
    });
  },
);
