import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  choosingChats,
  openChoosingTask,
} from "@/components/chat-choices/test-support/choosing-rig";
import type { MigrationChatChoicesRequest } from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  choicesAnswer,
  choicesRefusalAnswer,
} from "@/lib/chat-choices/__tests__/chat-choices-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useChatChoicesStore } from "@/lib/chat-choices/chat-choices-store";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";

const viewport = vi.hoisted(() => ({ phone: false }));
const binding = vi.hoisted(() => ({
  transportKey: "choosing-phone-refused-binding",
  client: { subscribeAvailabilityRecovered: () => () => undefined },
  pin: () => undefined,
  unpin: () => undefined,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  const mobileApp = await import("@/lib/mobile-app");
  const react = await import("react");
  return {
    ...original,
    useIsMobileViewport: () =>
      react.useSyncExternalStore(
        () => () => undefined,
        () => viewport.phone || mobileApp.isPhoneLayoutOnly(),
      ),
  };
});
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "default" }),
}));
vi.mock("@/hooks/host/use-host-stream-client-for", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientBindingFor: () => binding,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-directory-entry")
  >()),
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/lib/host/stream-auth-revalidator", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-auth-revalidator")
  >()),
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

beforeEach(() => {
  useWhatsNewStore.getState().close();
  viewport.phone = true;
  setPhoneLayoutOnly(false);
});
afterEach(() => {
  cleanup();
  viewport.phone = false;
  setPhoneLayoutOnly(false);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatChoicesStore.setState({ tasks: new Map() });
});

it("shows a refusal under the unlit, unpressed phone row", async () => {
  const answer = (request: MigrationChatChoicesRequest) =>
    Promise.resolve(
      request.kind === "save"
        ? choicesRefusalAnswer("m1", [], true, [
            { chatId: "refund", reason: "bot-archived", connections: [] },
          ])
        : choicesAnswer("m1", [], true),
    );
  await openChoosingTask({ chats: choosingChats(), chatChoicesAnswer: answer });
  fireEvent.mouseDown(await screen.findByRole("tab", { name: /^After/ }));
  const refund = screen
    .getAllByRole("button", { name: /^Refund edge cases(?:\s|$)/ })
    .at(-1);
  if (refund === undefined)
    throw new Error("Refund edge cases row was not drawn");
  fireEvent.click(refund);
  const tappedRow = refund.parentElement;
  expect(tappedRow).not.toBeNull();
  expect(tappedRow?.getAttribute("data-lit")).toBe("true");
  fireEvent.click(
    await screen.findByRole("option", { name: "Checkout page redesign" }),
  );
  const reason = await screen.findByText(
    "Couldn't change: that bot cannot take it",
  );
  const rowButton = screen
    .getAllByRole("button", { name: /^Refund edge cases(?:\s|$)/ })
    .at(-1);
  if (rowButton === undefined)
    throw new Error("Refund edge cases row was not drawn");
  const row = rowButton.parentElement;
  expect(row).not.toBeNull();
  expect(row?.getAttribute("data-lit")).not.toBe("true");
  expect(rowButton.getAttribute("aria-pressed")).not.toBe("true");
  expect(row?.textContent).toContain("Refund edge cases");
  expect(row?.contains(reason)).toBe(true);
  await waitFor(() =>
    expect(screen.queryByRole("listbox", { name: "Change to" })).toBeNull(),
  );
});

it("keeps the computer's refusal under the row that was refused", async () => {
  const answer = (request: MigrationChatChoicesRequest) =>
    Promise.resolve(
      request.kind === "save"
        ? choicesRefusalAnswer("m1", [], true, [
            { chatId: "load", reason: "bot-archived", connections: [] },
          ])
        : choicesAnswer("m1", [], true),
    );
  await openChoosingTask({ chats: choosingChats(), chatChoicesAnswer: answer });
  fireEvent.click(await screen.findByRole("button", { name: /Load test/ }));
  fireEvent.click(
    screen.getByRole("option", { name: "Checkout page redesign" }),
  );
  await waitFor(() =>
    expect(
      screen.getByText("Couldn't change: that bot cannot take it"),
    ).toBeTruthy(),
  );
});
