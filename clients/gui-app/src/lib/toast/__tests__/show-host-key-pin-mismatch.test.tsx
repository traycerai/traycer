import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { toast, Toaster } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { showHostKeyPinMismatch } from "@/lib/toast/show-host-key-pin-mismatch";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

afterEach(() => {
  cleanup();
  toast.dismiss();
  setSystemTabModalApi(null);
});

it("names the blocked computer and opens Hosts without selecting it", async () => {
  const openSettings = vi.fn();
  setSystemTabModalApi(systemTabModalApiFixture(openSettings));
  render(<Toaster />);
  act(() => showHostKeyPinMismatch("host-1", "Desk Mac"));

  const message = await screen.findByText(/Connection blocked/);
  const openHosts = screen.getByRole("button", { name: "Open Hosts" });
  expect(message.textContent).toContain("Desk Mac");
  expect(message.textContent).not.toContain("host-1");
  fireEvent.click(openHosts);
  expect(openSettings).toHaveBeenCalledWith(
    expect.objectContaining({ section: "host", hostId: null }),
  );
});
