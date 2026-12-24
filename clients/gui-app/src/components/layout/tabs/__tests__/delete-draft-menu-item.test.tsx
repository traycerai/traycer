import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  landingTab,
  storedDraftIds,
} from "@/components/composer/drafts/__tests__/drafts-list-test-fixtures";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { TabContextMenuContent } from "../tab-strip-context-menu";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.phone,
}));
const toastFn = vi.hoisted(() =>
  Object.assign(
    vi.fn<
      (
        message: string,
        options: { readonly action: { readonly onClick: () => void } },
      ) => void
    >(),
    { success: vi.fn(), error: vi.fn() },
  ),
);
vi.mock("sonner", () => ({ toast: toastFn }));

function openDraftMenu(draft: LandingDraftTab): void {
  useLandingDraftStore.setState({ drafts: [draft], activeDraftId: draft.id });
  const client = new QueryClient();
  const Wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
  render(
    <ContextMenu>
      <ContextMenuTrigger>Draft</ContextMenuTrigger>
      <TabContextMenuContent
        tab={{
          kind: "draft",
          id: draft.id,
          route: `/draft/${draft.id}`,
          name: "",
          icon: null,
          canDuplicate: false,
          canOpenInNewWindow: false,
        }}
        canClose
        canCloseOtherTabs
        canOpenInNewWindow={false}
        canEditTitle={false}
        taskPinnedState={null}
        isTaskPinPending={false}
        onClose={() => undefined}
        onCloseOtherTabs={() => undefined}
        onDuplicateTab={() => undefined}
        onOpenInNewWindow={() => undefined}
        onSplitCommand={() => undefined}
        onEditTitle={null}
        onSetTaskPinned={() => undefined}
      />
    </ContextMenu>,
    { wrapper: Wrapper },
  );
  fireEvent.contextMenu(screen.getByText("Draft"));
}

function lastRow(): HTMLElement {
  const last = screen.getAllByRole("menuitem").at(-1);
  if (last === undefined) throw new Error("the menu has no rows");
  return last;
}

describe("Delete draft in a draft tab's menu", () => {
  beforeEach(() => {
    viewport.phone = false;
    toastFn.mockReset();
  });

  afterEach(() => {
    cleanup();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });

  it("comes last, in red after a line, and deletes the draft with an Undo", () => {
    openDraftMenu(landingTab({ id: "draft-1", closed: false }));
    const row = lastRow();
    expect(row.textContent).toBe("Delete draft");
    expect(row.dataset.variant).toBe("destructive");
    expect(row.previousElementSibling?.getAttribute("role")).toBe("separator");

    fireEvent.click(row);

    expect(storedDraftIds()).toEqual([]);
    expect(toastFn).toHaveBeenCalledOnce();
    toastFn.mock.calls[0][1].action.onClick();
    expect(
      useLandingDraftStore.getState().drafts.map((draft) => draft.content),
    ).toEqual([landingTab({ id: "draft-1" }).content]);
  });

  it("is absent for an empty draft, which closing leaves nothing of", () => {
    openDraftMenu(
      landingTab({
        id: "draft-1",
        closed: false,
        content: { type: "doc", content: [] },
      }),
    );
    expect(lastRow().textContent).not.toBe("Delete draft");
  });

  it("stays out of the phone's menu", () => {
    viewport.phone = true;
    openDraftMenu(landingTab({ id: "draft-1", closed: false }));
    expect(lastRow().textContent).not.toBe("Delete draft");
  });
});
