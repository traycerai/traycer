import { createContext, useContext, useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { drawnFromNow, RecordCommits } from "./drawn-from-now";

const LabelContext = createContext("Start");

function ReadContext() {
  return <span data-testid="label">{useContext(LabelContext)}</span>;
}

function StoreLabel(props: { readonly store: StoreApi<string> }) {
  const label = useStore(props.store);
  return <span data-testid="label">{label}</span>;
}

function FlashLabel(props: { readonly store: StoreApi<string> }) {
  const label = useStore(props.store);
  useLayoutEffect(() => {
    if (label === "Work") props.store.setState("Desk");
  }, [label, props.store]);
  return <span data-testid="label">{label}</span>;
}

function ContextProvider(props: { readonly store: StoreApi<string> }) {
  const label = useStore(props.store);
  return (
    <LabelContext.Provider value={label}>
      <ReadContext />
    </LabelContext.Provider>
  );
}

function readLabel(): string {
  return document.querySelector('[data-testid="label"]')?.textContent ?? "";
}

afterEach(cleanup);

describe("drawnFromNow", () => {
  it("records an intermediate value across two consecutive synchronous commits without yielding", async () => {
    const store = createStore<string>(() => "Start");
    render(
      <RecordCommits>
        <StoreLabel store={store} />
      </RecordCommits>,
    );
    const drawn = drawnFromNow(readLabel);

    flushSync(() => store.setState("Work"));
    flushSync(() => store.setState("Desk"));
    await Promise.resolve();

    expect(drawn).toEqual(["Start", "Work", "Desk"]);
  });

  it("records a value drawn for one commit and replaced synchronously in useLayoutEffect", async () => {
    const store = createStore<string>(() => "Start");
    render(
      <RecordCommits>
        <FlashLabel store={store} />
      </RecordCommits>,
    );
    const drawn = drawnFromNow(readLabel);

    act(() => store.setState("Work"));
    await Promise.resolve();

    expect(drawn).toEqual(["Start", "Work", "Desk"]);
  });

  it("records a context-driven intermediate commit without yielding", async () => {
    const store = createStore<string>(() => "Start");
    render(
      <RecordCommits>
        <ContextProvider store={store} />
      </RecordCommits>,
    );
    const drawn = drawnFromNow(readLabel);

    flushSync(() => store.setState("Work"));
    flushSync(() => store.setState("Desk"));
    await Promise.resolve();

    expect(drawn).toEqual(["Start", "Work", "Desk"]);
  });
});
