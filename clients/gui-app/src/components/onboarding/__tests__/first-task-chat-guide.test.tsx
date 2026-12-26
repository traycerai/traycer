import { act, cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import { FirstTaskChatGuide } from "@/components/onboarding/first-task-guide";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";

// The card itself, which stands in the document's body and not in its chat.
vi.mock("@/components/onboarding/first-task-landing-guide", () => ({
  FirstTaskChatGuide: () => <aside aria-label="Continue here" />,
  FirstTaskLandingGuide: () => null,
}));

afterEach(() => {
  cleanup();
  act(() => useFirstTaskGuideStore.getState().prepare());
});

it("shows the first-task card while its chat is on screen, and takes it away in the draw that leaves", async () => {
  useFirstTaskGuideStore.getState().activate();
  const rootRef = createRef<HTMLElement>();
  const guide = (
    <FirstTaskChatGuide enabled rootRef={rootRef} hostId="host" chatId="chat" />
  );
  const task = (visible: boolean) => (
    <KeptSurface visible={visible} focused={visible}>
      {guide}
    </KeptSurface>
  );
  const view = render(task(true));
  await screen.findByRole("complementary", { name: "Continue here" });

  view.rerender(task(false));
  expect(screen.queryByRole("complementary")).toBeNull();

  view.rerender(task(true));
  screen.getByRole("complementary", { name: "Continue here" });
});
