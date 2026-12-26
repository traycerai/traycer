import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useAddressDraft } from "@/components/epic-canvas/renderers/use-address-draft";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
} from "@/lib/epics/epic-draft-guard";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";

const URL_A = "https://example.com/a";
const URL_B = "https://example.com/b";
const TYPED = "https://typed.example/path";

afterEach(() => {
  cleanup();
  __resetEpicDraftGuardForTests();
  coolAllEpics();
});

describe("useAddressDraft", () => {
  it("shows the live url until the field is touched", () => {
    const { result, rerender } = renderHook(
      (liveUrl: string) => useAddressDraft(liveUrl, 0),
      { initialProps: URL_A },
    );
    expect(result.current.addressValue).toBe(URL_A);
    rerender(URL_B);
    expect(result.current.addressValue).toBe(URL_B);
  });

  it("keeps a focused draft across a navigation and after the field is left", () => {
    const { result, rerender } = renderHook(
      (liveUrl: string) => useAddressDraft(liveUrl, 0),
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

  it("holds a submitted address across a url change until that navigation ends", () => {
    const { result, rerender } = renderHook(
      (props: { readonly url: string; readonly ended: number }) =>
        useAddressDraft(props.url, props.ended),
      { initialProps: { url: URL_A, ended: 0 } },
    );

    act(() => {
      result.current.onAddressSubmitted(TYPED);
    });
    expect(result.current.addressValue).toBe(TYPED);

    rerender({ url: URL_B, ended: 0 });
    expect(result.current.addressValue).toBe(TYPED);

    rerender({ url: URL_B, ended: 1 });
    expect(result.current.addressValue).toBe(URL_B);
  });

  it("keeps a submitted address when the field is left, until the navigation ends where it started", () => {
    const { result, rerender } = renderHook(
      (props: { readonly url: string; readonly ended: number }) =>
        useAddressDraft(props.url, props.ended),
      { initialProps: { url: URL_A, ended: 0 } },
    );

    act(() => {
      result.current.onAddressSubmitted(TYPED);
      result.current.onAddressFocusChange(false);
    });
    expect(result.current.addressValue).toBe(TYPED);

    rerender({ url: URL_A, ended: 1 });
    expect(result.current.addressValue).toBe(URL_A);
  });

  it("focuses and selects the registered field on demand (Cmd+L)", () => {
    const { result } = renderHook(() => useAddressDraft(URL_A, 0));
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

  it("holds the open task's draft guard only for typed unsubmitted text different from the page address, and re-holds if refused", () => {
    const EPIC_ID = "epic-address-draft";
    const handle = warmTask(EPIC_ID, []);
    const wrapper = ({ children }: { readonly children: ReactNode }) =>
      createElement(EpicSessionContext.Provider, { value: handle }, children);

    const { result } = renderHook(() => useAddressDraft(URL_A, 0), {
      wrapper,
    });
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    act(() => {
      result.current.onAddressChange(URL_A);
    });
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    act(() => {
      result.current.onAddressChange("");
    });
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    act(() => {
      result.current.onAddressChange(TYPED);
    });
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

    act(() => {
      result.current.onAddressRevert?.();
    });
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    act(() => {
      result.current.onAddressChange(TYPED);
    });
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

    act(() => {
      result.current.onAddressSubmitted(TYPED);
    });
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    act(() => {
      result.current.onAddressRefused(TYPED);
    });
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);
  });
});
