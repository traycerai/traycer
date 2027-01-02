import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HostKeyAlerts } from "@/components/settings/hosts/host-key-alerts";
import { authQueryKeys } from "@/lib/query-keys";

const shell = vi.hoisted(() => ({
  temporaryHostKeys: false,
  verifyHostKey: vi.fn(),
  refreshHostFleet: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => shell,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ directory: { refresh: shell.refresh } }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: {
      hosts: [],
      blockedHosts: [
        {
          hostId: "remote",
          displayName: "Linux",
          canVerify: true,
          staging: true,
        },
        {
          hostId: "shared",
          displayName: "Shared",
          canVerify: false,
          staging: true,
        },
      ],
    },
  }),
}));

afterEach(() => {
  cleanup();
  shell.temporaryHostKeys = false;
  vi.clearAllMocks();
});

it("explains temporary computer keys even when there is no key to verify", () => {
  const notice =
    "This tab remembers computer keys until you reload or close it.";
  shell.temporaryHostKeys = true;
  const { rerender } = render(<HostKeyAlerts team />);
  expect(screen.getByText(notice)).toBeTruthy();
  shell.temporaryHostKeys = false;
  rerender(<HostKeyAlerts team />);
  expect(screen.queryByText(notice)).toBeNull();
});

it("keeps blocked computers visible with an empty directory and refreshes every reader only after verification", async () => {
  const client = new QueryClient();
  const key = [...authQueryKeys.registeredHostsAll(), "scope"];
  client.setQueryData(key, { hosts: [] });
  const pending = Promise.withResolvers<boolean>();
  shell.verifyHostKey
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(true);
  render(
    <QueryClientProvider client={client}>
      <HostKeyAlerts team={false} />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("region", { name: "Shared" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Verify key" }));
  const field = screen.getByRole("textbox", { name: "Verification code" });
  const review = screen.getByRole("button", { name: "Review key" });
  fireEvent.change(field, { target: { value: "wrong" } });
  fireEvent.click(review);
  await screen.findByTestId("host-key-review-pending");
  expect(
    screen.getByRole("button", { name: "Review key" }).hasAttribute("disabled"),
  ).toBe(true);
  pending.resolve(false);
  await screen.findByRole("alert");
  expect(shell.refreshHostFleet).not.toHaveBeenCalled();
  expect(shell.refresh).not.toHaveBeenCalled();
  expect(client.getQueryState(key)?.isInvalidated).toBe(false);

  const refreshed = Promise.withResolvers<void>();
  const unsubscribe = client.getQueryCache().subscribe(() => {
    if (client.getQueryState(key)?.isInvalidated) refreshed.resolve();
  });
  fireEvent.change(field, { target: { value: "  abcd  " } });
  fireEvent.click(review);
  await refreshed.promise;
  unsubscribe();
  expect(shell.verifyHostKey).toHaveBeenLastCalledWith("remote", "ABCD");
  expect(shell.refreshHostFleet).toHaveBeenCalledTimes(1);
  expect(shell.refresh).toHaveBeenCalledTimes(1);
  client.clear();
});
