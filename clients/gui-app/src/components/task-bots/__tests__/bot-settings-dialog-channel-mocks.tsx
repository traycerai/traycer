import { screen, within } from "@testing-library/react";
import { setupDialogChannelsHooks } from "./bot-settings-dialog-channels-support";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, vi } from "vitest";

setupDialogChannelsHooks();

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
    getToasts: vi.fn(() => []),
  },
}));

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
});

// The services' own pages, which need the host runtime this window does not
// mount.
vi.mock(
  "@/hooks/bot-connectors/use-slack-page",
  () => import("@/components/task-bots/bot-channels/__tests__/slack-page-mock"),
);
vi.mock(
  "@/hooks/bot-connectors/use-discord-page",
  () =>
    import("@/components/task-bots/bot-channels/__tests__/discord-page-mock"),
);

vi.mock(
  "@/components/settings/environment/connector-settings-visit",
  () => import("./connector-settings-visit-mock"),
);

export function setupUser(): UserEvent {
  return userEvent.setup({ delay: null, skipHover: true });
}

export async function openSlackSheet(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  const open = screen.queryByRole("dialog", { name: "Slack" });
  if (open !== null) return open;
  await user.click(within(dialog).getByRole("button", { name: "Slack" }));
  return screen.findByRole("dialog", { name: "Slack" });
}

export async function openGeneralRule(
  user: UserEvent,
  dialog: HTMLElement,
): Promise<HTMLElement> {
  const sheet = await openSlackSheet(user, dialog);
  const rule = await within(sheet).findByRole("button", {
    name: /Starts on for #general:/,
  });
  await user.click(rule);
  return screen.findByRole("group", { name: "Starts on for #general" });
}
