import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EnvOverrideEditor } from "../env-override-editor";

const NO_ROW_NOTES: ReadonlyMap<string, string> = new Map();

type EnvCommit = (
  oldKey: string,
  newKey: string,
  value: string | null,
) => void | Promise<void>;
type EnvDelete = (key: string) => void | Promise<void>;

afterEach(() => {
  cleanup();
});

interface EditorInput {
  readonly overrides: readonly {
    readonly key: string;
    readonly value: string | null;
  }[];
  readonly onCommit: EnvCommit;
  readonly onDelete: EnvDelete;
}

function editorElement(input: EditorInput) {
  return (
    <EnvOverrideEditor
      onFreshAddOpenChange={undefined}
      overrides={input.overrides}
      disabled={false}
      rowNotes={NO_ROW_NOTES}
      staleRefusal={null}
      namePlaceholder="OPENAI_API_KEY"
      emptyLabel="No environment variables."
      onCommit={input.onCommit}
      onDelete={input.onDelete}
    />
  );
}

function renderEditor(input: EditorInput) {
  return render(editorElement(input));
}

describe("EnvOverrideEditor", () => {
  it("stages a new environment variable until the apply button is pressed, then keeps it as a disabled pending draft until the overrides list it", async () => {
    let finishRead: () => void = () => {
      throw new Error("read has not started");
    };
    const completedWrite = new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    const onCommit = vi.fn<EnvCommit>(() => completedWrite);
    const onDelete = vi.fn<EnvDelete>();
    const input: EditorInput = {
      overrides: [],
      onCommit,
      onDelete,
    };

    const view = renderEditor(input);

    expect(screen.queryByLabelText("New variable name")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));

    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "OPENAI_API_KEY" },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value: "token" },
    });

    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

    expect(onCommit).toHaveBeenCalledWith("", "OPENAI_API_KEY", "token");
    // The write was sent but no override lists it yet: the draft stays as
    // typed, disabled, with nothing offered to send it again.
    const name = screen.getByLabelText("New variable name");
    const value = screen.getByLabelText("New variable value");
    expect(name).toHaveProperty("value", "OPENAI_API_KEY");
    expect(name).toHaveProperty("disabled", true);
    expect(value).toHaveProperty("value", "token");
    expect(value).toHaveProperty("disabled", true);
    expect(onCommit).toHaveBeenCalledTimes(1);

    // The caller completes after the authoritative read: the draft closes
    // and the credential-shaped name is a saved row showing its value.
    await act(async () => {
      view.rerender(
        editorElement({
          ...input,
          overrides: [{ key: "OPENAI_API_KEY", value: "token" }],
        }),
      );
      finishRead();
      await completedWrite;
    });
    expect(screen.queryByLabelText("New variable name")).toBeNull();
    expect(screen.getByLabelText("Value for OPENAI_API_KEY")).toHaveProperty(
      "value",
      "token",
    );
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  describe("while a save is pending", () => {
    const GREY_LINE = /Applying on|Adding|Saving|Removing/;

    function expectNoSaveLine(): void {
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.queryByText(GREY_LINE)).toBeNull();
    }

    it("shows no line for an added variable, which still holds its draft disabled", async () => {
      const write = Promise.withResolvers<void>();
      const onCommit = vi.fn<EnvCommit>(() => write.promise);
      renderEditor({ overrides: [], onCommit, onDelete: vi.fn<EnvDelete>() });
      fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
      fireEvent.change(screen.getByLabelText("New variable name"), {
        target: { value: "ANTHROPIC_BASE_URL" },
      });
      fireEvent.change(screen.getByLabelText("New variable value"), {
        target: { value: "https://example.invalid" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

      expect(onCommit).toHaveBeenCalledWith(
        "",
        "ANTHROPIC_BASE_URL",
        "https://example.invalid",
      );
      expect(screen.getByLabelText("New variable name")).toHaveProperty(
        "disabled",
        true,
      );
      expectNoSaveLine();
      await act(async () => {
        write.resolve();
        await write.promise;
      });
      expectNoSaveLine();
    });

    it("shows no line for a saved edit", async () => {
      const write = Promise.withResolvers<void>();
      const onCommit = vi.fn<EnvCommit>(() => write.promise);
      renderEditor({
        overrides: [{ key: "NODE_ENV", value: "development" }],
        onCommit,
        onDelete: vi.fn<EnvDelete>(),
      });
      const value = screen.getByLabelText("Value for NODE_ENV");
      fireEvent.change(value, { target: { value: "production" } });
      fireEvent.blur(value);

      expect(onCommit).toHaveBeenCalledWith(
        "NODE_ENV",
        "NODE_ENV",
        "production",
      );
      expect(screen.getByLabelText("Value for NODE_ENV")).toHaveProperty(
        "disabled",
        true,
      );
      expectNoSaveLine();
      await act(async () => {
        write.resolve();
        await write.promise;
      });
    });

    it("shows no line for a removal", async () => {
      const write = Promise.withResolvers<void>();
      const onDelete = vi.fn<EnvDelete>(() => write.promise);
      renderEditor({
        overrides: [{ key: "NODE_ENV", value: "development" }],
        onCommit: vi.fn<EnvCommit>(),
        onDelete,
      });
      fireEvent.click(screen.getByRole("button", { name: "Remove NODE_ENV" }));

      expect(onDelete).toHaveBeenCalledWith("NODE_ENV");
      expect(screen.getByLabelText("Value for NODE_ENV")).toHaveProperty(
        "disabled",
        true,
      );
      expectNoSaveLine();
      await act(async () => {
        write.resolve();
        await write.promise;
      });
    });
  });

  describe("when a save fails", () => {
    it("shows the failure's own message in the red line", async () => {
      const onCommit = vi
        .fn<EnvCommit>()
        .mockRejectedValueOnce(new Error("The host refused this variable."));
      renderEditor({ overrides: [], onCommit, onDelete: vi.fn<EnvDelete>() });
      fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
      fireEvent.change(screen.getByLabelText("New variable name"), {
        target: { value: "ANTHROPIC_BASE_URL" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

      expect((await screen.findByRole("alert")).textContent).toBe(
        "The host refused this variable.",
      );
      expect(screen.queryByRole("status")).toBeNull();
    });

    // The editor's catch takes whatever the caller threw, and only a caller
    // that wraps it hands back an Error.
    it.each([
      { reason: "a string", rejection: "refused" },
      { reason: "nothing", rejection: undefined },
    ])(
      "says Couldn't save this variable. when the save fails with $reason",
      async ({ rejection }) => {
        const onCommit = vi.fn<EnvCommit>().mockRejectedValueOnce(rejection);
        renderEditor({
          overrides: [],
          onCommit,
          onDelete: vi.fn<EnvDelete>(),
        });
        fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
        fireEvent.change(screen.getByLabelText("New variable name"), {
          target: { value: "ANTHROPIC_BASE_URL" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

        expect((await screen.findByRole("alert")).textContent).toBe(
          "Couldn't save this variable.",
        );
      },
    );

    it("clears the red line when the next save starts", async () => {
      const retry = Promise.withResolvers<void>();
      const onCommit = vi
        .fn<EnvCommit>()
        .mockRejectedValueOnce(new Error("The host refused this variable."))
        .mockImplementationOnce(() => retry.promise);
      renderEditor({ overrides: [], onCommit, onDelete: vi.fn<EnvDelete>() });
      fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
      fireEvent.change(screen.getByLabelText("New variable name"), {
        target: { value: "ANTHROPIC_BASE_URL" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));
      await screen.findByRole("alert");

      fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

      expect(onCommit).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => {
        retry.resolve();
        await retry.promise;
      });
    });
  });

  it("discards a staged environment variable without applying it", () => {
    const onCommit = vi.fn<EnvCommit>();
    const onDelete = vi.fn<EnvDelete>();

    renderEditor({
      overrides: [],
      onCommit,
      onDelete,
    });

    fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "ANTHROPIC_API_KEY" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Discard variable" }));

    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("New variable name")).toBeNull();
  });

  it("keeps existing rows removable with the bin icon", () => {
    const onCommit = vi.fn<EnvCommit>();
    const onDelete = vi.fn<EnvDelete>();

    renderEditor({
      overrides: [{ key: "OPENAI_API_KEY", value: "token" }],
      onCommit,
      onDelete,
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Remove OPENAI_API_KEY" }),
    );

    expect(onDelete).toHaveBeenCalledWith("OPENAI_API_KEY");
  });

  it("flags edge whitespace in a value rather than silently trimming it", () => {
    const onCommit = vi.fn<EnvCommit>();
    const onDelete = vi.fn<EnvDelete>();

    renderEditor({
      overrides: [{ key: "KIMI_CODE_HOME", value: " /workspace/kimi " }],
      onCommit,
      onDelete,
    });

    // Rendering alone must not rewrite the value. The spawned CLI receives it
    // byte for byte and the providers disagree about what a padded value MEANS
    // - most treat it as a relative path, a few strip it and call it unset - so
    // the editor states the consequence and leaves the choice with the user.
    expect(
      screen.queryByText(/Leading or trailing spaces are part of this value/),
    ).not.toBeNull();
    expect(onCommit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Trim spaces" }));

    expect(onCommit).toHaveBeenCalledWith(
      "KIMI_CODE_HOME",
      "KIMI_CODE_HOME",
      "/workspace/kimi",
    );
  });

  it("says nothing about a value with no edge whitespace", () => {
    const onCommit = vi.fn<EnvCommit>();
    const onDelete = vi.fn<EnvDelete>();

    renderEditor({
      overrides: [{ key: "KIMI_CODE_HOME", value: "/workspace/kimi" }],
      onCommit,
      onDelete,
    });

    // Interior spaces are ordinary in a path and are NOT what diverges - only
    // the edges are, so a notice here would be noise on a correct value.
    expect(screen.queryByRole("button", { name: "Trim spaces" })).toBeNull();
  });

  it("flags edge whitespace on the staged add row without committing it", () => {
    const onCommit = vi.fn<EnvCommit>();
    const onDelete = vi.fn<EnvDelete>();

    renderEditor({
      overrides: [],
      onCommit,
      onDelete,
    });

    fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "COPILOT_HOME" },
    });
    const valueField = screen.getByLabelText("New variable value");
    fireEvent.change(valueField, { target: { value: "  /workspace/copilot" } });

    fireEvent.click(screen.getByRole("button", { name: "Trim spaces" }));

    // Staged, not written: the add row commits on Apply alone, so trimming here
    // must edit the draft and nothing else.
    expect(onCommit).not.toHaveBeenCalled();
    expect((valueField as HTMLInputElement).value).toBe("/workspace/copilot");

    fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

    expect(onCommit).toHaveBeenCalledWith(
      "",
      "COPILOT_HOME",
      "/workspace/copilot",
    );
  });

  describe("a value is stored whatever it looks like", () => {
    const SIGN_IN_URL = "https://ghp_x@github.com/o/r";

    function addRow(onCommit: EnvCommit, value: string): void {
      renderEditor({
        overrides: [],
        onCommit,
        onDelete: vi.fn<EnvDelete>(),
      });
      fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
      fireEvent.change(screen.getByLabelText("New variable name"), {
        target: { value: "REPO_URL" },
      });
      fireEvent.change(screen.getByLabelText("New variable value"), {
        target: { value },
      });
      fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));
    }

    it("commits a staged sign-in URL", () => {
      const onCommit = vi.fn<EnvCommit>();

      addRow(onCommit, SIGN_IN_URL);

      expect(onCommit).toHaveBeenCalledWith("", "REPO_URL", SIGN_IN_URL);
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    });

    it("applies a staged value that is a plain URL or text", () => {
      for (const value of ["https://github.com/o/r", "production"]) {
        const onCommit = vi.fn<EnvCommit>();
        addRow(onCommit, value);
        expect(onCommit).toHaveBeenCalledWith("", "REPO_URL", value);
        cleanup();
      }
    });

    function renderRow(onCommit: EnvCommit) {
      return render(
        <EnvOverrideEditor
          onFreshAddOpenChange={undefined}
          overrides={[{ key: "REPO_URL", value: "https://github.com/o/r" }]}
          disabled={false}
          rowNotes={NO_ROW_NOTES}
          staleRefusal={null}
          namePlaceholder="OPENAI_API_KEY"
          emptyLabel="No environment variables."
          onCommit={onCommit}
          onDelete={vi.fn<EnvDelete>()}
        />,
      );
    }

    it("commits a row edited into a sign-in URL on blur", () => {
      const onCommit = vi.fn<EnvCommit>();
      renderRow(onCommit);

      const field = screen.getByLabelText("Value for REPO_URL");
      fireEvent.change(field, { target: { value: SIGN_IN_URL } });
      fireEvent.blur(field);

      expect(onCommit).toHaveBeenCalledWith(
        "REPO_URL",
        "REPO_URL",
        SIGN_IN_URL,
      );
    });

    it("commits a row edited into a plain value on blur", () => {
      const onCommit = vi.fn<EnvCommit>();
      renderRow(onCommit);

      const field = screen.getByLabelText("Value for REPO_URL");
      fireEvent.change(field, { target: { value: "https://github.com/o/s" } });
      fireEvent.blur(field);

      expect(onCommit).toHaveBeenCalledWith(
        "REPO_URL",
        "REPO_URL",
        "https://github.com/o/s",
      );
    });

    it("commits a plain edit and a sign-in URL when the row unmounts", () => {
      const plainCommit = vi.fn<EnvCommit>();
      const plain = renderRow(plainCommit);
      fireEvent.change(screen.getByLabelText("Value for REPO_URL"), {
        target: { value: "https://github.com/o/s" },
      });
      plain.unmount();
      expect(plainCommit).toHaveBeenCalledWith(
        "REPO_URL",
        "REPO_URL",
        "https://github.com/o/s",
      );

      const signIn = vi.fn<EnvCommit>();
      const view = renderRow(signIn);
      fireEvent.change(screen.getByLabelText("Value for REPO_URL"), {
        target: { value: SIGN_IN_URL },
      });
      view.unmount();
      expect(signIn).toHaveBeenCalledWith("REPO_URL", "REPO_URL", SIGN_IN_URL);
    });
  });
});

describe("EnvOverrideEditor credential-shaped names", () => {
  function renderWith(input: {
    readonly overrides: readonly {
      readonly key: string;
      readonly value: string | null;
    }[];
    readonly onCommit: EnvCommit;
  }) {
    return render(
      <EnvOverrideEditor
        onFreshAddOpenChange={undefined}
        overrides={input.overrides}
        disabled={false}
        rowNotes={NO_ROW_NOTES}
        staleRefusal={null}
        namePlaceholder="OPENAI_API_KEY"
        emptyLabel="No environment variables."
        onCommit={input.onCommit}
        onDelete={vi.fn<EnvDelete>()}
      />,
    );
  }

  function addRow(name: string, value: string): void {
    fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: name },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));
  }

  it("commits an added variable whose name looks like a credential", () => {
    const onCommit = vi.fn<EnvCommit>();
    renderWith({ overrides: [], onCommit });

    addRow("OPENAI_API_KEY", "sk-x");

    expect(onCommit).toHaveBeenCalledWith("", "OPENAI_API_KEY", "sk-x");
    expect(screen.queryByTestId("env-key-refusal")).toBeNull();
  });

  it("commits a credential-shaped name whatever the value, an empty one included", () => {
    const onCommit = vi.fn<EnvCommit>();
    renderWith({ overrides: [], onCommit });

    addRow("GITHUB_TOKEN", "");

    expect(onCommit).toHaveBeenCalledWith("", "GITHUB_TOKEN", "");
    expect(screen.queryByTestId("env-key-refusal")).toBeNull();
  });

  it("commits renaming an existing row to a credential-shaped name on blur", () => {
    const onCommit = vi.fn<EnvCommit>();
    renderWith({
      overrides: [{ key: "EDITOR", value: "vim" }],
      onCommit,
    });

    const name = screen.getByLabelText("Name for EDITOR");
    fireEvent.change(name, { target: { value: "GITHUB_TOKEN" } });
    fireEvent.blur(name);

    expect(onCommit).toHaveBeenCalledWith("EDITOR", "GITHUB_TOKEN", "vim");
    expect(screen.queryByTestId("env-key-refusal")).toBeNull();
  });

  it("commits when a row unmounts with a credential-shaped name still in its field", () => {
    const onCommit = vi.fn<EnvCommit>();
    const view = renderWith({
      overrides: [{ key: "EDITOR", value: "vim" }],
      onCommit,
    });

    fireEvent.change(screen.getByLabelText("Name for EDITOR"), {
      target: { value: "GITHUB_TOKEN" },
    });
    view.unmount();

    expect(onCommit).toHaveBeenCalledWith("EDITOR", "GITHUB_TOKEN", "vim");
  });

  it("still commits an ordinary name and value", () => {
    const onCommit = vi.fn<EnvCommit>();
    renderWith({ overrides: [], onCommit });

    addRow("EDITOR", "vim");

    expect(onCommit).toHaveBeenCalledWith("", "EDITOR", "vim");
  });
});

describe("EnvOverrideEditor saved values that look like a key", () => {
  const SAVED_VALUE = "sk-9fA3kLm2Qx7ZpR4tVb8NcW1yHd6Je5Gs";
  const NAME = "ANTHROPIC_API_KEY";

  function renderSaved(input: {
    readonly onCommit: EnvCommit;
    readonly onDelete: EnvDelete;
  }) {
    render(
      <EnvOverrideEditor
        onFreshAddOpenChange={undefined}
        overrides={[
          { key: NAME, value: SAVED_VALUE },
          { key: "NODE_ENV", value: "production" },
        ]}
        disabled={false}
        rowNotes={new Map([[NAME, "Only on this computer."]])}
        staleRefusal={null}
        namePlaceholder="OPENAI_API_KEY"
        emptyLabel="No environment variables."
        renderDetails={(key) =>
          key === NAME ? <span data-testid="row-details">Details</span> : null
        }
        onCommit={input.onCommit}
        onDelete={input.onDelete}
      />,
    );
  }

  it("shows the row's value in its field with the note and details kept, and an edit commits with the row's key", () => {
    const onCommit = vi.fn<EnvCommit>();
    renderSaved({ onCommit, onDelete: vi.fn<EnvDelete>() });

    const field = screen.getByLabelText<HTMLInputElement>(`Value for ${NAME}`);
    expect(field.value).toBe(SAVED_VALUE);
    const row = field.closest("li");
    if (row === null) throw new Error("the value field is outside a row");
    expect(within(row).getByTestId("env-row-note").textContent).toBe(
      "Only on this computer.",
    );
    expect(within(row).getByTestId("row-details")).toBeTruthy();

    fireEvent.change(field, { target: { value: "sk-replacement-value" } });
    fireEvent.blur(field);

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(NAME, NAME, "sk-replacement-value");
  });
});

describe("EnvOverrideEditor saved multi-line value", () => {
  it("keeps the line breaks of a saved value and commits an edited one with the row's key", () => {
    const saved = "-----BEGIN KEY-----\nabc\n-----END KEY-----";
    const edited = "-----BEGIN KEY-----\ndef\nghi\n-----END KEY-----";
    const onCommit = vi.fn<EnvCommit>();
    renderEditor({
      overrides: [{ key: "SIGNING_KEY", value: saved }],
      onCommit,
      onDelete: vi.fn<EnvDelete>(),
    });

    const field = screen.getByLabelText("Value for SIGNING_KEY");
    expect(field).toHaveProperty("value", saved);

    fireEvent.change(field, { target: { value: edited } });
    fireEvent.blur(field);

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("SIGNING_KEY", "SIGNING_KEY", edited);
  });

  it("switches to a multi-line field on a paste with CRLF and commits it as LF", () => {
    const onCommit = vi.fn<EnvCommit>();
    renderEditor({
      overrides: [{ key: "NOTES", value: "old" }],
      onCommit,
      onDelete: vi.fn<EnvDelete>(),
    });
    const input = screen.getByLabelText<HTMLInputElement>("Value for NOTES");
    input.setSelectionRange(0, input.value.length);

    fireEvent.paste(input, { clipboardData: { getData: () => "a\r\nb" } });

    const textarea = screen.getByLabelText("Value for NOTES");
    expect(textarea).toBeInstanceOf(HTMLTextAreaElement);
    expect(textarea).toHaveProperty("value", "a\nb");
    fireEvent.blur(textarea);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("NOTES", "NOTES", "a\nb");
  });

  it("keeps a value stored from elsewhere when an untouched field is blurred", () => {
    const onCommit = vi.fn<EnvCommit>();
    const input = {
      onCommit,
      onDelete: vi.fn<EnvDelete>(),
    };
    const view = renderEditor({
      ...input,
      overrides: [{ key: "NOTES", value: "old" }],
    });

    view.rerender(
      editorElement({ ...input, overrides: [{ key: "NOTES", value: "new" }] }),
    );
    const field = screen.getByLabelText("Value for NOTES");
    field.focus();
    fireEvent.blur(field);

    expect(onCommit).not.toHaveBeenCalled();
    expect(field).toHaveProperty("value", "new");
  });

  it("keeps an edited multi-line draft in a multi-line field when the stored value turns single-line", () => {
    const onCommit = vi.fn<EnvCommit>();
    const input = { onCommit, onDelete: vi.fn<EnvDelete>() };
    const view = renderEditor({
      ...input,
      overrides: [{ key: "NOTES", value: "p\nq" }],
    });
    fireEvent.change(screen.getByLabelText("Value for NOTES"), {
      target: { value: "a\nb" },
    });

    view.rerender(
      editorElement({ ...input, overrides: [{ key: "NOTES", value: "x" }] }),
    );

    const field = screen.getByLabelText("Value for NOTES");
    expect(field).toBeInstanceOf(HTMLTextAreaElement);
    expect(field).toHaveProperty("value", "a\nb");
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("NOTES", "NOTES", "a\nb");
  });

  it("keeps the same multi-line field when its saved value turns single-line after the line break is removed", () => {
    const input = {
      onCommit: vi.fn<EnvCommit>(),
      onDelete: vi.fn<EnvDelete>(),
    };
    const view = renderEditor({
      ...input,
      overrides: [{ key: "NOTES", value: "p\nq" }],
    });
    const field = screen.getByLabelText("Value for NOTES");
    fireEvent.change(field, { target: { value: "pq" } });
    fireEvent.blur(field);

    view.rerender(
      editorElement({ ...input, overrides: [{ key: "NOTES", value: "pq" }] }),
    );

    expect(screen.getByLabelText("Value for NOTES")).toBe(field);
    expect(document.body.contains(field)).toBe(true);
    expect(field).toBeInstanceOf(HTMLTextAreaElement);
  });

  it("shows a saved value with only a CR in a multi-line field", () => {
    renderEditor({
      overrides: [{ key: "NOTES", value: "a\rb" }],
      onCommit: vi.fn<EnvCommit>(),
      onDelete: vi.fn<EnvDelete>(),
    });

    expect(screen.getByLabelText("Value for NOTES")).toBeInstanceOf(
      HTMLTextAreaElement,
    );
  });

  it("commits nothing when a saved CRLF value is focused and blurred untouched", () => {
    const onCommit = vi.fn<EnvCommit>();
    renderEditor({
      overrides: [{ key: "NOTES", value: "a\r\nb" }],
      onCommit,
      onDelete: vi.fn<EnvDelete>(),
    });
    const field = screen.getByLabelText("Value for NOTES");

    field.focus();
    fireEvent.blur(field);

    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("EnvOverrideEditor saved row Enter", () => {
  it.each([
    ["an IME composition", { isComposing: true }],
    ["Safari's IME confirmation", { keyCode: 229 }],
  ])("keeps the edit open on an Enter that confirms %s", (_name, init) => {
    const onCommit = vi.fn<EnvCommit>();
    renderEditor({
      overrides: [{ key: "NODE_ENV", value: "development" }],
      onCommit,
      onDelete: vi.fn<EnvDelete>(),
    });
    const field = screen.getByLabelText("Value for NODE_ENV");
    field.focus();
    fireEvent.change(field, { target: { value: "production" } });

    fireEvent.keyDown(field, { key: "Enter", ...init });

    expect(document.activeElement).toBe(field);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("EnvOverrideEditor add row Enter", () => {
  function openAddRow(input: EditorInput): void {
    renderEditor(input);
    fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "NODE_ENV" },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value: "production" },
    });
  }

  it.each([
    ["an IME composition", { isComposing: true }],
    ["Safari's IME confirmation", { keyCode: 229 }],
  ])("does not add on an Enter that confirms %s", (_name, init) => {
    const onCommit = vi.fn<EnvCommit>();
    openAddRow({ overrides: [], onCommit, onDelete: vi.fn<EnvDelete>() });

    fireEvent.keyDown(screen.getByLabelText("New variable value"), {
      key: "Enter",
      ...init,
    });

    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByLabelText("New variable value")).toBeTruthy();
  });

  it("spends an adding Enter so an enclosing form or key handler does not also act", () => {
    const onCommit = vi.fn<EnvCommit>();
    const onSubmit = vi.fn();
    const onAncestorKeyDown = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <div role="toolbar" tabIndex={-1} onKeyDown={onAncestorKeyDown}>
          {editorElement({
            overrides: [],
            onCommit,
            onDelete: vi.fn<EnvDelete>(),
          })}
        </div>
      </form>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "NODE_ENV" },
    });

    const delivered = fireEvent.keyDown(
      screen.getByLabelText("New variable name"),
      { key: "Enter" },
    );

    expect(onCommit).toHaveBeenCalledWith("", "NODE_ENV", "");
    expect(delivered).toBe(false);
    expect(onAncestorKeyDown).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
