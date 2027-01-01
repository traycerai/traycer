import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatPortForward } from "@traycer/protocol/host/port-forward";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { PortForwardRow } from "@/components/chat/port-forward-row";
import { setMobileApp } from "@/lib/mobile-app";
import { sandboxHostEntryWithoutOwner } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { tooltipTextFor } from "@/components/ui/__tests__/tooltip-probe";

const openLinkSpy = vi.fn();
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLinkSpy,
}));

const requestSpy = vi.fn();
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    request: requestSpy,
    getActiveHostId: () => "host-listen",
  }),
}));

const directoryData = vi.hoisted(
  (): { current: readonly HostDirectoryEntry[] | undefined } => ({
    current: undefined,
  }),
);
const clipboardDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: directoryData.current }),
}));

function directoryEntry(over: Partial<HostDirectoryEntry>): HostDirectoryEntry {
  return {
    hostId: "host-listen",
    label: "Some machine",
    kind: "remote",
    websocketUrl: "wss://example.invalid/rpc",
    version: "1.0.0",
    transportDialability: "dialable",
    ...over,
  };
}

function sandboxEntry(hostId: string, label: string) {
  return { ...sandboxHostEntryWithoutOwner(hostId), label };
}

function forward(over: Partial<ChatPortForward>): ChatPortForward {
  return {
    forwardId: "forward-1",
    description: "dev server",
    target: { hostId: "host-target", port: 3000 },
    listen: { hostId: "host-listen", requestedPort: 8080, boundPort: null },
    state: "active",
    stateReason: null,
    createdAtMs: 1,
    recentEvents: [],
    ...over,
  };
}

function renderRow(input: {
  readonly forward: ChatPortForward;
  readonly stoppable: boolean;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return render(
    <ul>
      <PortForwardRow forward={input.forward} stoppable={input.stoppable} />
    </ul>,
    { wrapper: Wrapper },
  );
}

interface DeferredWrite {
  readonly value: string;
  readonly promise: Promise<void>;
  readonly reject: (reason: unknown) => void;
  readonly resolve: () => void;
}

function deferredClipboardWrites(): {
  readonly writes: DeferredWrite[];
  readonly writeText: (value: string) => Promise<void>;
} {
  const writes: DeferredWrite[] = [];
  const writeText = (value: string): Promise<void> => {
    let rejectWrite: (reason: unknown) => void = () => undefined;
    let resolveWrite: () => void = () => undefined;
    const promise = new Promise<void>((resolve, reject) => {
      resolveWrite = resolve;
      rejectWrite = reject;
    });
    writes.push({ value, promise, reject: rejectWrite, resolve: resolveWrite });
    return promise;
  };
  return { writes, writeText };
}

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  vi.clearAllMocks();
  directoryData.current = undefined;
  setMobileApp(false);
  if (clipboardDescriptor === undefined) {
    Reflect.deleteProperty(navigator, "clipboard");
  } else {
    Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  }
});

describe("<PortForwardRow />", () => {
  it("renders the description, the listen-port badge, and the Forwarding state", () => {
    renderRow({
      forward: forward({ description: "api server", state: "active" }),
      stoppable: true,
    });

    expect(screen.getByText("api server")).not.toBeNull();
    expect(screen.getByText(":8080")).not.toBeNull();
    expect(screen.getByText("Forwarding")).not.toBeNull();
  });

  it("prefers the bound port for the badge once one exists", () => {
    renderRow({
      forward: forward({
        listen: { hostId: "host-listen", requestedPort: 8080, boundPort: 8099 },
      }),
      stoppable: true,
    });

    expect(screen.getByText(":8099")).not.toBeNull();
    expect(screen.queryByText(":8080")).toBeNull();
  });

  it("renders the Interrupted state badge for an interrupted forward", () => {
    renderRow({
      forward: forward({ state: "interrupted" }),
      stoppable: true,
    });

    expect(screen.getByText("Interrupted")).not.toBeNull();
    expect(screen.queryByText("Forwarding")).toBeNull();
  });

  it("labels the stop control Stop while active and sends portForward.stop on click", async () => {
    const fwd = forward({ forwardId: "forward-active", state: "active" });
    renderRow({ forward: fwd, stoppable: true });

    const stopButton = screen.getByRole("button", { name: /Stop/ });
    expect(stopButton.textContent).toContain("Stop");
    expect(stopButton.textContent).not.toContain("Clear");

    fireEvent.click(stopButton);

    await waitFor(() => {
      expect(requestSpy).toHaveBeenCalledWith("portForward.stop", {
        forwardId: "forward-active",
      });
    });
  });

  it("labels the stop control Clear while interrupted and sends the same portForward.stop RPC", async () => {
    const fwd = forward({
      forwardId: "forward-interrupted",
      state: "interrupted",
    });
    renderRow({ forward: fwd, stoppable: true });

    const clearButton = screen.getByRole("button", { name: /Clear/ });
    expect(clearButton.textContent).toContain("Clear");
    expect(clearButton.textContent).not.toContain("Stop");

    fireEvent.click(clearButton);

    await waitFor(() => {
      expect(requestSpy).toHaveBeenCalledWith("portForward.stop", {
        forwardId: "forward-interrupted",
      });
    });
  });

  it("renders no stop/clear control when stoppable is false", () => {
    renderRow({ forward: forward({}), stoppable: false });

    expect(screen.queryByRole("button", { name: /Stop/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Clear/ })).toBeNull();
  });

  it("carries the 'record goes away' warning in the Clear tooltip", () => {
    renderRow({
      forward: forward({ forwardId: "forward-1", state: "interrupted" }),
      stoppable: true,
    });

    const clearButton = screen.getByRole("button", { name: /Clear/ });
    const trigger = clearButton.closest('[data-slot="tooltip-trigger"]');
    expect(trigger).not.toBeNull();
    const tip = trigger === null ? null : tooltipTextFor(trigger);
    expect(tip).toContain("Its record goes away");
  });

  describe("Open in browser", () => {
    it("is offered when the listener's host is a local directory entry and the forward is active", () => {
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", kind: "local" }),
      ];
      renderRow({
        forward: forward({
          forwardId: "forward-1",
          listen: {
            hostId: "host-listen",
            requestedPort: 8080,
            boundPort: null,
          },
          state: "active",
        }),
        stoppable: true,
      });

      expect(screen.getByTestId("port-forward-open-forward-1")).not.toBeNull();
    });

    it("is absent when the listener's host is a remote directory entry", () => {
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", kind: "remote" }),
      ];
      renderRow({
        forward: forward({ forwardId: "forward-1" }),
        stoppable: true,
      });

      expect(screen.queryByTestId("port-forward-open-forward-1")).toBeNull();
    });

    // Fails closed: the directory has a LOCAL entry, just not for this
    // listener's host - so a naive "is there any local entry in the
    // directory" implementation would wrongly show the button here.
    it("is absent when the directory has no entry for the listener's host, even though it has a local entry for another host", () => {
      directoryData.current = [
        directoryEntry({ hostId: "some-other-host", kind: "local" }),
      ];
      renderRow({
        forward: forward({
          forwardId: "forward-1",
          listen: {
            hostId: "host-listen",
            requestedPort: 8080,
            boundPort: null,
          },
        }),
        stoppable: true,
      });

      expect(screen.queryByTestId("port-forward-open-forward-1")).toBeNull();
    });

    it("is absent when directory data is undefined", () => {
      directoryData.current = undefined;
      renderRow({
        forward: forward({ forwardId: "forward-1" }),
        stoppable: true,
      });

      expect(screen.queryByTestId("port-forward-open-forward-1")).toBeNull();
    });

    it("is absent when interrupted even though the listener is local", () => {
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", kind: "local" }),
      ];
      renderRow({
        forward: forward({ forwardId: "forward-1", state: "interrupted" }),
        stoppable: true,
      });

      expect(screen.queryByTestId("port-forward-open-forward-1")).toBeNull();
    });

    it("opens http://localhost:<port> in the app browser on click", () => {
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", kind: "local" }),
      ];
      renderRow({
        forward: forward({
          forwardId: "forward-1",
          listen: {
            hostId: "host-listen",
            requestedPort: 8080,
            boundPort: 8099,
          },
          state: "active",
        }),
        stoppable: true,
      });

      fireEvent.click(screen.getByTestId("port-forward-open-forward-1"));

      expect(openLinkSpy).toHaveBeenCalledTimes(1);
      const [url, kind, eventish] = openLinkSpy.mock.calls[0] as [
        string,
        string,
        Record<string, unknown>,
      ];
      expect(url).toBe("http://localhost:8099");
      expect(kind).toBe("app");
      expect(eventish).toMatchObject({
        altKey: false,
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
      });
    });

    it("shows and opens the fallback port above 1023 when a low target port could not bind locally", () => {
      directoryData.current = [
        directoryEntry({
          hostId: "host-listen",
          label: "Dev laptop",
          kind: "local",
        }),
        directoryEntry({
          hostId: "host-target",
          label: "Sandbox",
          kind: "remote",
        }),
      ];
      renderRow({
        forward: forward({
          forwardId: "forward-low",
          target: { hostId: "host-target", port: 80 },
          listen: {
            hostId: "host-listen",
            requestedPort: 80,
            boundPort: 52_143,
          },
          state: "active",
        }),
        stoppable: true,
      });

      expect(screen.getByText(":52143")).not.toBeNull();
      expect(screen.queryByText(":80")).toBeNull();

      fireEvent.click(screen.getByTestId("port-forward-open-forward-low"));
      expect(openLinkSpy).toHaveBeenCalledWith(
        "http://localhost:52143",
        "app",
        expect.objectContaining({ button: 0 }),
      );

      fireEvent.click(screen.getByTestId("port-forward-row-forward-low"));
      expect(screen.getByText(/Dev laptop · Computer:52143/)).not.toBeNull();
      expect(screen.getByText(/Sandbox · Computer:80/)).not.toBeNull();
    });
  });

  describe("expanded detail", () => {
    it("shows a copyable bound address only for a named receiver in the installed app", () => {
      setMobileApp(true);
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", label: "Studio" }),
        sandboxEntry("host-target", "Preview"),
      ];
      renderRow({
        forward: forward({
          listen: {
            hostId: "host-listen",
            requestedPort: 5173,
            boundPort: 5174,
          },
          target: { hostId: "host-target", port: 5173 },
        }),
        stoppable: false,
      });
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

      expect(document.body.textContent).toContain("On Studio · localhost:5174");
      expect(
        screen.getByRole("button", { name: "Copy address" }),
      ).not.toBeNull();
      expect(screen.getByText(/Preview · Sandbox:5173/)).not.toBeNull();
      expect(screen.queryByRole("button", { name: /Stop|Clear/ })).toBeNull();
    });

    it("keeps a receiver literally named the host and offers copy", () => {
      setMobileApp(true);
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", label: "the host" }),
      ];
      renderRow({
        forward: forward({
          listen: {
            hostId: "host-listen",
            requestedPort: 5173,
            boundPort: 5174,
          },
        }),
        stoppable: true,
      });
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

      expect(document.body.textContent).toContain(
        "On the host · localhost:5174",
      );
      expect(
        screen.getByRole("button", { name: "Copy address" }),
      ).not.toBeNull();
    });

    it.each([
      [" ", "host-target"],
      ["host-listen", " "],
    ] as const)(
      "falls back for blank or ID labels on both endpoints (%s / %s)",
      (listenLabel, targetLabel) => {
        setMobileApp(true);
        directoryData.current = [
          directoryEntry({ hostId: "host-listen", label: listenLabel }),
          directoryEntry({ hostId: "host-target", label: targetLabel }),
        ];
        renderRow({
          forward: forward({
            listen: {
              hostId: "host-listen",
              requestedPort: 5173,
              boundPort: 5174,
            },
            target: { hostId: "host-target", port: 5173 },
          }),
          stoppable: true,
        });
        fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

        expect(document.body.textContent).toContain(
          "another computer:5174 → another computer:5173",
        );
        expect(
          screen.queryByRole("button", { name: "Copy address" }),
        ).toBeNull();
      },
    );

    it("removes copy when a valid active forward becomes interrupted, unbound, or unavailable", () => {
      setMobileApp(true);
      directoryData.current = [sandboxEntry("host-listen", "Preview")];
      const input = {
        forward: forward({
          listen: {
            hostId: "host-listen",
            requestedPort: 5173,
            boundPort: 5174,
          },
        }),
        stoppable: false,
      };
      const view = renderRow(input);
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));
      expect(
        screen.getByRole("button", { name: "Copy address" }),
      ).not.toBeNull();

      view.rerender(
        <ul>
          <PortForwardRow
            forward={forward({
              listen: {
                hostId: "host-listen",
                requestedPort: 5173,
                boundPort: null,
              },
            })}
            stoppable={false}
          />
        </ul>,
      );
      expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();

      view.rerender(
        <ul>
          <PortForwardRow
            forward={forward({
              listen: {
                hostId: "host-listen",
                requestedPort: 5173,
                boundPort: 5174,
              },
              state: "interrupted",
            })}
            stoppable={false}
          />
        </ul>,
      );

      expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();

      directoryData.current = [];
      view.rerender(
        <ul>
          <PortForwardRow
            forward={forward({
              listen: {
                hostId: "host-listen",
                requestedPort: 5173,
                boundPort: 5174,
              },
            })}
            stoppable={false}
          />
        </ul>,
      );
      expect(document.body.textContent).toContain("another computer:5174");
      expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();
    });

    it("copies the bound address, not the requested port, for a non-stoppable row", async () => {
      setMobileApp(true);
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", label: "Studio" }),
      ];
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      renderRow({
        forward: forward({
          listen: {
            hostId: "host-listen",
            requestedPort: 5173,
            boundPort: 5174,
          },
        }),
        stoppable: false,
      });
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));
      fireEvent.click(screen.getByRole("button", { name: "Copy address" }));

      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith("localhost:5174"),
      );
    });

    it("reports a missing clipboard API and lets the person dismiss the error by collapsing", () => {
      setMobileApp(true);
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", label: "Studio" }),
      ];
      Reflect.deleteProperty(navigator, "clipboard");
      renderRow({
        forward: forward({
          listen: {
            hostId: "host-listen",
            requestedPort: 5173,
            boundPort: 5174,
          },
        }),
        stoppable: true,
      });
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));
      fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
      expect(screen.getByRole("alert").textContent).toBe(
        "Couldn't copy address.",
      );
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each([
      ["desktop", 1280],
      ["narrow web", 390],
    ] as const)("does not add copy controls to a %s row", (_surface, width) => {
      vi.stubGlobal("innerWidth", width);
      setMobileApp(false);
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", label: "Studio" }),
      ];
      renderRow({
        forward: forward({
          listen: {
            hostId: "host-listen",
            requestedPort: 5173,
            boundPort: 5174,
          },
        }),
        stoppable: true,
      });
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

      expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();
      expect(document.body.textContent).toContain("Studio · Computer:5174");
    });

    it("ignores a failed copy after the row rebinds and copies only its new port", async () => {
      setMobileApp(true);
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", label: "Studio" }),
      ];
      const { writes, writeText } = deferredClipboardWrites();
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      const view = renderRow({
        forward: forward({
          listen: {
            hostId: "host-listen",
            requestedPort: 5173,
            boundPort: 5174,
          },
        }),
        stoppable: false,
      });
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));
      fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
      await waitFor(() => expect(writes).toHaveLength(1));
      const oldWrite = writes[0];

      view.rerender(
        <ul>
          <PortForwardRow
            forward={forward({
              listen: {
                hostId: "host-listen",
                requestedPort: 5173,
                boundPort: 5180,
              },
            })}
            stoppable={false}
          />
        </ul>,
      );
      await act(async () => {
        oldWrite.reject(new Error("old binding write failed"));
        await oldWrite.promise.catch(() => undefined);
      });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.body.textContent).toContain("On Studio · localhost:5180");
      expect(writes).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
      await waitFor(() => expect(writes).toHaveLength(2));
      const newWrite = writes[1];
      await act(async () => {
        newWrite.resolve();
        await newWrite.promise;
      });
      expect(writes[1]).toEqual(
        expect.objectContaining({ value: "localhost:5180" }),
      );
    });

    it("does not show an older failed clipboard write after a later retry succeeds", async () => {
      setMobileApp(true);
      directoryData.current = [
        directoryEntry({ hostId: "host-listen", label: "Studio" }),
      ];
      const { writes, writeText } = deferredClipboardWrites();
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText },
      });
      renderRow({
        forward: forward({
          listen: {
            hostId: "host-listen",
            requestedPort: 5173,
            boundPort: 5174,
          },
        }),
        stoppable: false,
      });
      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));
      const copy = screen.getByRole("button", { name: "Copy address" });
      fireEvent.click(copy);
      await waitFor(() => expect(writes).toHaveLength(1));
      const failedWrite = writes[0];
      await act(async () => {
        failedWrite.reject(new Error("clipboard failure"));
        await failedWrite.promise.catch(() => undefined);
      });
      expect(screen.getByRole("alert").textContent).toBe(
        "Couldn't copy address.",
      );

      fireEvent.click(copy);
      fireEvent.click(copy);
      await waitFor(() => expect(writes).toHaveLength(3));
      const olderRetry = writes[1];
      const newestRetry = writes[2];
      await act(async () => {
        newestRetry.resolve();
        await newestRetry.promise;
      });
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => {
        olderRetry.reject(new Error("older retry clipboard failure"));
        await olderRetry.promise.catch(() => undefined);
      });
      expect(screen.queryByRole("alert")).toBeNull();

      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));
      expect(screen.queryByRole("button", { name: "Copy address" })).toBeNull();
    });

    it("shows both endpoints with their directory names and kinds", () => {
      directoryData.current = [
        directoryEntry({
          hostId: "host-listen",
          label: "Dev laptop",
          kind: "local",
        }),
        directoryEntry({
          hostId: "host-target",
          kind: "remote",
          label: "Build box",
        }),
      ];
      renderRow({
        forward: forward({
          forwardId: "forward-1",
          listen: {
            hostId: "host-listen",
            requestedPort: 8080,
            boundPort: null,
          },
          target: { hostId: "host-target", port: 3000 },
        }),
        stoppable: true,
      });

      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

      expect(screen.getByText(/Dev laptop · Computer:8080/)).not.toBeNull();
      expect(screen.getByText(/Build box · Computer:3000/)).not.toBeNull();
    });

    it("labels an unknown target host as another machine", () => {
      directoryData.current = [];
      renderRow({
        forward: forward({
          forwardId: "forward-1",
          target: { hostId: "host-unknown", port: 3000 },
        }),
        stoppable: true,
      });

      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

      expect(screen.getByText(/another computer:3000/)).not.toBeNull();
    });

    it("shows the stateReason when non-null", () => {
      directoryData.current = [];
      renderRow({
        forward: forward({
          forwardId: "forward-1",
          state: "interrupted",
          stateReason: "the target port stopped listening",
        }),
        stoppable: true,
      });

      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

      expect(
        screen.getByText("the target port stopped listening"),
      ).not.toBeNull();
    });

    it("hides the reason line entirely when stateReason is null", () => {
      directoryData.current = [];
      const { container } = renderRow({
        forward: forward({ forwardId: "forward-1", stateReason: null }),
        stoppable: true,
      });

      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

      // The endpoint line is the only `<p>` this detail renders; a second
      // one would be the reason paragraph rendering even though the reason
      // is null.
      expect(container.querySelectorAll("p")).toHaveLength(1);
    });

    it("lists recent events newest first with their labels", () => {
      directoryData.current = [];
      renderRow({
        forward: forward({
          forwardId: "forward-1",
          recentEvents: [
            { atMs: 1, kind: "port-taken", detail: "first detail" },
            { atMs: 2, kind: "target-refused", detail: "second detail" },
          ],
        }),
        stoppable: true,
      });

      fireEvent.click(screen.getByTestId("port-forward-row-forward-1"));

      const items = screen.getAllByText(/Port unavailable|Nothing listening/);
      expect(items.map((el) => el.textContent)).toEqual([
        "Nothing listening",
        "Port unavailable",
      ]);
    });
  });
});
