import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxCreateRequest } from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "./sandbox-binding-fixture";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { installRunnerHostSnapshot } from "@/lib/host/runner-host-snapshot";

const state = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  toastError: vi.fn<(message: string) => void>(),
}));

vi.mock("sonner", () => ({ toast: { error: state.toastError } }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => state.binding,
}));

import { useSandboxCreate } from "@/hooks/sandboxes/use-sandbox-create-mutation";

const REQUEST: SandboxCreateRequest = {
  os: "linux",
  cpus: 2,
  memoryMb: 4096,
  diskMb: null,
  region: null,
  displayName: "build-box",
  idleMinutes: null,
  burst: false,
  createdByHostId: null,
  createdByAgentId: null,
  environmentId: null,
  destroyAfterRestingMinutes: null,
  createdByTaskId: null,
  clientRequestId: null,
};

const REFUSALS: ReadonlyArray<{
  readonly name: string;
  readonly answer: SandboxCreateFetchResult;
  readonly cause: string;
  readonly remedy: string;
}> = [
  {
    name: "too few credits",
    answer: {
      ...refusal(402, "insufficient_credit"),
      shortfallMc: 1_250,
      creditSource: "personal",
    },
    cause: "Your credits don't cover an hour of this sandbox.",
    remedy: "Add $1.25 and try again.",
  },
  {
    name: "a frozen sandbox",
    answer: refusal(402, "sandbox_frozen"),
    cause: "This sandbox is out of credits.",
    remedy: "Add credits to wake it.",
  },
];

afterEach(() => {
  cleanup();
  leaveBuyingCase();
  state.toastError.mockClear();
});

describe.each(BUYING_CASES)("a refused create on $name", (buyingCase) => {
  it.each(REFUSALS)("says why for $name", async ({ answer, cause, remedy }) => {
    installRunnerHostSnapshot(
      createFakeRunnerHost({
        appStorefront: enterBuyingCase(buyingCase),
      }),
    );
    const binding = createFakeSandboxBinding();
    binding.auth.createSandbox.mockResolvedValue(answer);
    state.binding = binding;
    const queryClient = new QueryClient();
    const { result } = renderHook(() => useSandboxCreate("toast", true), {
      wrapper: (props: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ request: REQUEST, teamName: null }),
      ).rejects.toThrow();
    });

    const said = {
      link: `${cause} ${remedy}`,
      words: `${cause} You can add credit on our website.`,
      nothing: cause,
    }[buyingCase.offer];
    expect(state.toastError.mock.calls).toEqual([[said]]);
  });
});
