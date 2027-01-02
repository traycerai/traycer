import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostTrustAlertBridge } from "@/providers/host-trust-alert-bridge";
import { RunnerHostProvider } from "@/providers/runner-host-provider";

interface ShownToast {
  readonly id: string;
  readonly action: ReactNode;
  readonly onAutoClose: () => void;
}

const toast = vi.hoisted(() => ({
  warning: vi.fn<(message: string, options: ShownToast) => void>(),
}));

vi.mock("sonner", () => ({ toast }));

interface TrustEmitters {
  readonly mismatch: (entry: {
    readonly hostId: string;
    readonly pinLocation: string;
  }) => void;
  readonly pending: (entry: {
    readonly hostname: string;
    readonly error: string;
  }) => void;
}

/**
 * The desktop platform bridge, with only the two subscriptions this reader
 * probes for. Anything else on it is irrelevant to whether the refusal
 * reaches a person.
 */
function renderWithTrustBridge(): TrustEmitters {
  const handlers: {
    mismatch: null | ((entry: { hostId: string; pinLocation: string }) => void);
    pending: null | ((entry: { hostname: string; error: string }) => void);
  } = { mismatch: null, pending: null };
  const runnerHost = Object.assign(
    new MockRunnerHost({
      signInUrl: "https://example.com",
      authnBaseUrl: "https://auth.example.com",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
    {
      platform: {
        hostKeyPin: {
          onMismatch: (
            handler: (entry: { hostId: string; pinLocation: string }) => void,
          ) => {
            handlers.mismatch = handler;
            return {
              dispose: () => {
                handlers.mismatch = null;
              },
            };
          },
        },
        certTrust: {
          onPending: (
            handler: (entry: { hostname: string; error: string }) => void,
          ) => {
            handlers.pending = handler;
            return {
              dispose: () => {
                handlers.pending = null;
              },
            };
          },
        },
      },
    },
  );
  render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <HostTrustAlertBridge />
    </RunnerHostProvider>,
  );
  return {
    mismatch: (entry) => {
      if (handlers.mismatch === null) throw new Error("no mismatch reader");
      act(() => handlers.mismatch?.(entry));
    },
    pending: (entry) => {
      if (handlers.pending === null) throw new Error("no pending reader");
      act(() => handlers.pending?.(entry));
    },
  };
}

describe("<HostTrustAlertBridge />", () => {
  afterEach(() => {
    cleanup();
    toast.warning.mockClear();
  });

  it("names the host and the recovery when a host key no longer matches its pin", () => {
    renderWithTrustBridge().mismatch({
      hostId: "host-there",
      pinLocation: "/Users/me/pins.json",
    });

    expect(toast.warning).toHaveBeenCalledTimes(1);
    const [message] = toast.warning.mock.calls[0] ?? [];
    expect(message).toContain("host-there");
    expect(message).toContain("Settings → Hosts");
    expect(message).not.toContain("/Users/me/pins.json");
  });

  it("collects every refused certificate in one toast that does not come back", async () => {
    const { pending } = renderWithTrustBridge();
    pending({
      hostname: "auth.example.com",
      error: "net::ERR_CERT_AUTHORITY_INVALID",
    });
    pending({
      hostname: "assets.example.com",
      error: "net::ERR_CERT_DATE_INVALID",
    });

    const [first, second] = toast.warning.mock.calls;
    expect(second[1].id).toBe(first[1].id);
    expect(second[0]).toBe("Couldn't connect. Check your network.");

    render(second[1].action);
    await userEvent.pointer({
      keys: "[TouchA]",
      target: screen.getByRole("button", { name: "Error details" }),
    });
    const details = await screen.findByRole("tooltip");
    expect(details.textContent).toContain(
      "auth.example.com (net::ERR_CERT_AUTHORITY_INVALID)",
    );
    expect(details.textContent).toContain(
      "assets.example.com (net::ERR_CERT_DATE_INVALID)",
    );

    second[1].onAutoClose();
    pending({
      hostname: "relay.example.com",
      error: "net::ERR_CERT_AUTHORITY_INVALID",
    });
    expect(toast.warning).toHaveBeenCalledTimes(2);
  });

  it("mounts nothing on a shell with no platform bridge", () => {
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://example.com",
      authnBaseUrl: "https://auth.example.com",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    render(
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostTrustAlertBridge />
      </RunnerHostProvider>,
    );

    expect(toast.warning).not.toHaveBeenCalled();
  });
});
