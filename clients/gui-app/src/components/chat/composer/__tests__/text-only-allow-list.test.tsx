/**
 * While a box takes text only, its editor, the button that queues what the
 * editor holds, a Send that says why it is off, and the controls of an existing
 * call respond (`useTextOnlyAllowList`). The gate makes other controls inert
 * as they appear and stops presses, clicks and keys aimed at them.
 */
import { useRef, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTextOnlyAllowList } from "../text-only-allow-list";

const heard = {
  ancestor: vi.fn<() => void>(),
  toolbar: vi.fn<() => void>(),
  editor: vi.fn<() => void>(),
  queue: vi.fn<() => void>(),
};

function Box(props: {
  readonly on: boolean;
  readonly banners: HTMLElement | null;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const handlers = useTextOnlyAllowList(props.on, box, props.banners);
  const hear = (listener: () => void) => ({
    onClick: listener,
    onMouseDown: listener,
    onPointerDown: listener,
    onKeyDown: listener,
  });
  return (
    <div ref={box} data-testid="box" {...handlers}>
      <div data-testid="ancestor" {...hear(heard.ancestor)}>
        <div data-testid="decor" />
        <div
          data-composer-editor=""
          data-testid="editor"
          {...hear(heard.editor)}
        />
      </div>
      <div data-testid="toolbar" {...hear(heard.toolbar)}>
        <button type="button" data-testid="toolbar-button">
          Model
        </button>
        <button type="button">Attach</button>
      </div>
      <div data-testid="queue-row">
        <button
          type="button"
          data-queues-follow-up=""
          data-testid="queue"
          {...hear(heard.queue)}
        >
          Queue
        </button>
        <span data-testid="queue-hint" />
      </div>
      <div data-testid="owned" inert />
      <div data-testid="empty-slot" />
    </div>
  );
}

function pick(testId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-testid="${testId}"]`,
  );
  if (element === null) throw new Error(`no ${testId}`);
  return element;
}

const isInert = (testId: string): boolean => pick(testId).hasAttribute("inert");

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  Object.values(heard).forEach((listener) => listener.mockClear());
});

function CallAndModel(): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const handlers = useTextOnlyAllowList(true, box, null);
  return (
    <div ref={box} {...handlers}>
      <button
        type="button"
        data-testid="model-next-to-call"
        onClick={heard.toolbar}
      >
        Model
      </button>
      <button
        type="button"
        data-call-bar-control=""
        data-testid="call-end"
        onClick={heard.queue}
      >
        End
      </button>
    </div>
  );
}

it("lets a call control act while a neighboring model control stays inert", () => {
  render(<CallAndModel />);
  expect(pick("model-next-to-call").closest("[inert]")).not.toBeNull();
  expect(pick("call-end").closest("[inert]")).toBeNull();
  fireEvent.click(pick("model-next-to-call"));
  fireEvent.click(pick("call-end"));
  expect(heard.toolbar).not.toHaveBeenCalled();
  expect(heard.queue).toHaveBeenCalledOnce();
});

describe("a box's allow-list while it takes text only", () => {
  it.each([
    "data-composer-editor",
    "data-queues-follow-up",
    "data-stop-turn",
    "data-send-off",
    "data-call-bar-control",
  ])(
    "recomputes inherited inert when %s changes on an existing control",
    async (attribute) => {
      render(<Box on banners={null} />);
      const button = pick("toolbar-button");
      expect(button.closest("[inert]")).toBe(pick("toolbar"));
      await act(async () => {
        button.setAttribute(attribute, "");
      });
      expect(button.closest("[inert]")).toBeNull();
      fireEvent.click(button);
      expect(heard.toolbar).toHaveBeenCalledOnce();
      await act(async () => {
        button.removeAttribute(attribute);
      });
      expect(button.closest("[inert]")).toBe(pick("toolbar"));
      expect(isInert("owned")).toBe(true);
    },
  );

  it("makes inert, at the highest level, whatever holds neither the editor nor the queue button", () => {
    render(<Box on banners={null} />);

    expect(isInert("toolbar")).toBe(true);
    expect(isInert("toolbar-button")).toBe(false);
    expect(isInert("decor")).toBe(true);
    expect(isInert("queue-hint")).toBe(true);
    expect(isInert("empty-slot")).toBe(true);
    for (const holder of ["box", "ancestor", "editor", "queue", "queue-row"])
      expect(isInert(holder)).toBe(false);
  });

  it("covers the banners drawn above the box as well", () => {
    const banners = document.createElement("div");
    banners.innerHTML = "<button>Reconnect</button>";
    document.body.appendChild(banners);

    const view = render(<Box on banners={banners} />);

    expect(banners.hasAttribute("inert")).toBe(true);
    view.rerender(<Box on={false} banners={banners} />);
    expect(banners.hasAttribute("inert")).toBe(false);
  });

  it("makes an element drawn later inert", async () => {
    render(<Box on banners={null} />);
    const late = document.createElement("div");
    late.innerHTML = "<button>Late</button>";

    act(() => {
      pick("box").appendChild(late);
    });

    await waitFor(() => expect(late.hasAttribute("inert")).toBe(true));
  });

  it("makes an inert element live again once it comes to hold the queue button", async () => {
    render(<Box on banners={null} />);
    expect(isInert("empty-slot")).toBe(true);
    const queue = document.createElement("button");
    queue.setAttribute("data-queues-follow-up", "");

    act(() => {
      pick("empty-slot").appendChild(queue);
    });

    await waitFor(() => expect(isInert("empty-slot")).toBe(false));
  });

  it("leaves an element its owner made inert so, and takes away only its own inert when it turns off", () => {
    const view = render(<Box on banners={null} />);
    expect(isInert("owned")).toBe(true);

    view.rerender(<Box on={false} banners={null} />);

    expect(isInert("owned")).toBe(true);
    for (const touched of ["toolbar", "decor", "queue-hint", "empty-slot"])
      expect(isInert(touched)).toBe(false);
  });
});

describe("a box's allow-list handlers while it takes text only", () => {
  const events: ReadonlyArray<
    readonly [string, (element: HTMLElement) => void]
  > = [
    ["pointerdown", (element) => fireEvent.pointerDown(element)],
    ["mousedown", (element) => fireEvent.mouseDown(element)],
    ["click", (element) => fireEvent.click(element)],
    ["keydown", (element) => fireEvent.keyDown(element, { key: "Enter" })],
  ];

  it.each(events)(
    "stops a %s aimed at an ancestor of the editor, or at anything else that responds to nothing, before its own handler",
    (_name, fire) => {
      render(<Box on banners={null} />);

      fire(pick("ancestor"));
      fire(pick("toolbar"));
      fire(pick("toolbar-button"));

      expect(heard.ancestor).not.toHaveBeenCalled();
      expect(heard.toolbar).not.toHaveBeenCalled();
    },
  );

  it.each(events)(
    "passes a %s aimed at the editor or the queue button",
    (_name, fire) => {
      render(<Box on banners={null} />);

      fire(pick("editor"));
      fire(pick("queue"));

      expect(heard.editor).toHaveBeenCalledTimes(1);
      expect(heard.queue).toHaveBeenCalledTimes(1);
    },
  );

  it.each(events)("passes every %s once it is off", (_name, fire) => {
    render(<Box on={false} banners={null} />);

    fire(pick("ancestor"));
    fire(pick("toolbar"));

    expect(heard.ancestor).toHaveBeenCalledTimes(1);
    expect(heard.toolbar).toHaveBeenCalledTimes(1);
  });
});
