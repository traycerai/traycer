import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { AuthService } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import { profileResponse } from "./team-chat-auto-archive-test-support";

const VALIDATION_URL = "http://localhost:5005/api/v3/user/negotiated";
const TEAM_URL =
  "https://server.test.invalid/api/traycer/chat-auto-archive/teams/team-a";
const SAVED_TOAST = "Couldn't save the auto-archive setting.";

const bound = vi.hoisted((): { auth: AuthService | null } => ({ auth: null }));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: bound.auth }),
}));

const ACME: EnvironmentDescriptorV11 = {
  environmentId: "env-a",
  ownerKind: "organization",
  ownerId: "team-a",
  roomId: "room-a",
  label: "Acme",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 1,
  providerHandle: null,
};

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: { environments: [ACME] } }),
}));

import { TeamChatAutoArchiveRow } from "@/components/settings/environment/team-chat-auto-archive-row";

interface Mounted {
  readonly host: MockRunnerHost;
  readonly service: AuthService;
  readonly queryClient: QueryClient;
  readonly puts: string[];
  /** Answers the one save that was sent with a refusal. */
  readonly refusePut: () => void;
}

const services: AuthService[] = [];
let restoreFetch: () => void = () => undefined;

beforeEach(() => {
  useAuthStore.getState().setSignedOut();
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  toast.dismiss();
  while (services.length > 0) services.pop()?.dispose();
  useAuthStore.getState().setSignedOut();
  restoreFetch();
  bound.auth = null;
});

function storedToastTitles(): unknown[] {
  return toast
    .getToasts()
    .flatMap((entry) => ("title" in entry ? [entry.title] : []));
}

/** The row, with an enable press on account A's sign-in: held offline, or sent and unanswered. */
async function mountWithSave(held: boolean): Promise<Mounted> {
  const puts: string[] = [];
  const refusal: { current: () => void } = { current: () => undefined };
  const originalFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (
      input: string | URL | Request,
      init: RequestInit | undefined,
    ): Promise<Response> => {
      const url = input instanceof Request ? input.url : String(input);
      const authorization = new Headers(init?.headers).get("Authorization");
      if (url === VALIDATION_URL)
        return Promise.resolve(
          profileResponse(
            authorization === "Bearer token-b" ? "user-b" : "user-a",
          ),
        );
      if (url === TEAM_URL && init?.method === "PUT") {
        puts.push(authorization ?? "");
        return new Promise<Response>((resolve) => {
          refusal.current = () => resolve(new Response(null, { status: 500 }));
        });
      }
      if (url === TEAM_URL)
        return Promise.resolve(
          new Response("null", {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      return Promise.resolve(new Response(null, { status: 500 }));
    },
  );
  restoreFetch = () => {
    vi.unstubAllGlobals();
    globalThis.fetch = originalFetch;
  };
  const host = new MockRunnerHost({
    signInUrl:
      "https://auth.traycer.ai/sign-in?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const service = new AuthService({ runnerHost: host });
  services.push(service);
  await host.tokenStore.signIn(
    { token: "token-a", refreshToken: "token-a-refresh" },
    { id: "user-a", email: "user-a@example.com", name: "user-a" },
  );
  await service.start();
  bound.auth = service;

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <TeamChatAutoArchiveRow environmentId="env-a" role={ACME.effectiveRole} />,
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
  const mainSwitch = (): HTMLElement =>
    screen.getByRole("switch", { name: "Archive idle agents automatically" });
  await waitFor(() =>
    expect(mainSwitch().hasAttribute("disabled")).toBe(false),
  );
  if (held) onlineManager.setOnline(false);
  await userEvent.click(mainSwitch());
  if (held) {
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
        true,
      ),
    );
  } else {
    await waitFor(() => expect(puts).toHaveLength(1));
  }
  return {
    host,
    service,
    queryClient,
    puts,
    refusePut: () => refusal.current(),
  };
}

function mutationStatus(queryClient: QueryClient): string | undefined {
  return queryClient.getMutationCache().getAll()[0]?.state.status;
}

describe("TeamChatAutoArchiveRow save whose sign-in ended while held", () => {
  it("sends nothing and says it on the open page when the same account re-enters", async () => {
    const row = await mountWithSave(true);

    await row.service.signOut();
    await row.host.tokenStore.signIn(
      { token: "token-a2", refreshToken: "token-a2-refresh" },
      { id: "user-a", email: "user-a@example.com", name: "user-a" },
    );
    await vi.waitFor(() => {
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-a2");
    });
    await waitFor(() =>
      expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-a"),
    );
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(row.queryClient)).toBe("error"));
    expect(row.puts).toEqual([]);
    expect(storedToastTitles()).toContain(SAVED_TOAST);
  });

  it("sends nothing and says nothing when another account signed in", async () => {
    const row = await mountWithSave(true);

    await row.host.tokenStore.signIn(
      { token: "token-b", refreshToken: "token-b-refresh" },
      { id: "user-b", email: "user-b@example.com", name: "user-b" },
    );
    await vi.waitFor(() => {
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-b");
    });
    await waitFor(() =>
      expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-b"),
    );
    onlineManager.setOnline(true);

    await waitFor(() => expect(mutationStatus(row.queryClient)).toBe("error"));
    expect(row.puts).toEqual([]);
    expect(storedToastTitles()).toEqual([]);
  });
});

describe("TeamChatAutoArchiveRow save refused after it was sent, once its sign-in ended", () => {
  it("says nothing to another account", async () => {
    const row = await mountWithSave(false);

    await row.host.tokenStore.signIn(
      { token: "token-b", refreshToken: "token-b-refresh" },
      { id: "user-b", email: "user-b@example.com", name: "user-b" },
    );
    await vi.waitFor(() => {
      expect(row.service.getCurrentSessionSnapshot().token).toBe("token-b");
    });
    await waitFor(() =>
      expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-b"),
    );
    row.refusePut();

    await waitFor(() => expect(mutationStatus(row.queryClient)).toBe("error"));
    expect(row.puts).toEqual(["Bearer token-a"]);
    expect(storedToastTitles()).toEqual([]);
  });
});
