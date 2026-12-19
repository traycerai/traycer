import { cleanup, render } from "@testing-library/react";
import DOMPurify from "dompurify";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceFileIconSpriteSheet } from "../workspace-file-icons";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("renders the same sprite markup on a later mount and sanitizes it once", () => {
  const sanitize = vi.spyOn(DOMPurify, "sanitize");

  const first = render(<WorkspaceFileIconSpriteSheet />);
  const firstMarkup = first.container.innerHTML;
  first.unmount();
  const second = render(<WorkspaceFileIconSpriteSheet />);

  expect(firstMarkup).toContain("<symbol");
  expect(second.container.innerHTML).toBe(firstMarkup);
  expect(sanitize).toHaveBeenCalledTimes(1);
});
