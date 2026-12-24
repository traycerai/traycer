import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useSurfaceHold,
  type SurfaceHold,
} from "@/components/epic-canvas/surface-host/surface-hold";

afterEach(cleanup);

/**
 * A surface whose rows are drawn into it through a portal from outside, as a
 * chat's lower rows are into its record's dock.
 */
function Dock(props: {
  readonly hold: SurfaceHold;
  readonly onSave: () => void;
}): ReactNode {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [rows, setRows] = useState<HTMLElement | null>(null);
  useSurfaceHold(props.hold, surfaceRef);
  return (
    <>
      <div ref={surfaceRef}>
        <div ref={setRows} />
      </div>
      {rows === null
        ? null
        : createPortal(
            <form
              onSubmit={(event) => {
                event.preventDefault();
                props.onSave();
              }}
            >
              <input aria-label="Note" />
              <button type="submit">Save</button>
            </form>,
            rows,
          )}
    </>
  );
}

describe("useSurfaceHold", () => {
  it("holds a form a key in its text field submits, until the session is back", () => {
    const onSave = vi.fn();
    const { rerender } = render(<Dock hold="acts" onSave={onSave} />);
    const form = screen.getByRole("textbox").closest("form");
    if (form === null) throw new Error("the note has no form");
    fireEvent.submit(form);
    expect(onSave).not.toHaveBeenCalled();

    rerender(<Dock hold="none" onSave={onSave} />);
    fireEvent.submit(form);
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("takes no key on a control, and leaves the text field to the person", () => {
    render(<Dock hold="acts" onSave={() => undefined} />);
    const note = screen.getByRole("textbox");
    note.focus();
    expect(document.activeElement).toBe(note);
    screen.getByRole("button", { name: "Save" }).focus();

    expect(document.activeElement).toBe(document.body);
  });
});
