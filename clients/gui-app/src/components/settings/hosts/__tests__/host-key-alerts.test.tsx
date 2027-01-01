import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HostKeyAlerts } from "@/components/settings/hosts/host-key-alerts";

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
          displayName: null,
          canVerify: false,
          staging: true,
        },
      ],
    },
  }),
}));

afterEach(cleanup);

it("names blocked computers without offering a manual action, including on an older desktop", () => {
  const page = render(<HostKeyAlerts team={false} />);
  expect(screen.getByRole("region", { name: "Linux" }).textContent).toContain(
    "Traycer couldn’t verify",
  );
  expect(screen.getByRole("region", { name: "shared" })).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  page.rerender(<HostKeyAlerts team />);
  expect(screen.queryByRole("region")).toBeNull();
});
