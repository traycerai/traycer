import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useAddressDraft } from "@/components/epic-canvas/renderers/use-address-draft";

const URL_A = "https://example.com/a";
const URL_B = "https://example.com/b";
const TYPED = "https://typed.example/path";

afterEach(() => {
  cleanup();
});

describe("useAddressDraft", () => {
  it("shows the live url until the field is touched", () => {
    const { result, rerender } = renderHook(
      (liveUrl: string) => useAddressDraft(liveUrl, false),
      { initialProps: URL_A },
    );
    expect(result.current.addressValue).toBe(URL_A);
    rerender(URL_B);
    expect(result.current.addressValue).toBe(URL_B);
  });

  it("keeps a focused draft across a navigation and after the field is left", () => {
    const { result, rerender } = renderHook(
      (liveUrl: string) => useAddressDraft(liveUrl, false),
      { initialProps: URL_A },
    );

    act(() => {
      result.current.onAddressFocusChange(true);
    });
    expect(result.current.addressValue).toBe(URL_A);

    act(() => {
      result.current.onAddressChange(TYPED);
    });
    rerender(URL_B);
    expect(result.current.addressValue).toBe(TYPED);

    act(() => {
      result.current.onAddressFocusChange(false);
    });
    expect(result.current.addressValue).toBe(TYPED);
  });

  it("holds a submitted draft until the next navigation lands", () => {
    const { result, rerender } = renderHook(
      (liveUrl: string) => useAddressDraft(liveUrl, false),
      { initialProps: URL_A },
    );

    act(() => {
      result.current.onAddressSubmitted(TYPED);
    });
    expect(result.current.addressValue).toBe(TYPED);

    // The redirect the submit landed on wins, not what was typed.
    rerender(URL_B);
    expect(result.current.addressValue).toBe(URL_B);
  });

  it("keeps a submitted address when the field is left", () => {
    const { result } = renderHook(
      (liveUrl: string) => useAddressDraft(liveUrl, false),
      {
        initialProps: URL_A,
      },
    );

    act(() => {
      result.current.onAddressSubmitted(TYPED);
      result.current.onAddressFocusChange(false);
    });
    expect(result.current.addressValue).toBe(TYPED);
  });

  it("focuses and selects the registered field on demand (Cmd+L)", () => {
    const { result } = renderHook(() => useAddressDraft(URL_A, false));
    const input = document.createElement("input");
    input.value = URL_A;
    document.body.appendChild(input);

    // Nothing registered yet: must not throw, must not focus anything.
    act(() => {
      result.current.focusAddress();
    });
    expect(document.activeElement).not.toBe(input);

    act(() => {
      result.current.setAddressInput(input);
      result.current.focusAddress();
    });
    expect(document.activeElement).toBe(input);
    // Selected, so typing a new URL replaces the old one.
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(URL_A.length);

    input.remove();
  });
});
