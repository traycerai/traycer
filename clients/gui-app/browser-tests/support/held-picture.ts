import type { Locator } from "@playwright/test";

/** Stop a real paste at its file read. Only this file waits. */
export async function pasteHeldPicture(editor: Locator, id: number) {
  await editor.evaluate(async (node, index) => {
    const canvas = document.createElement("canvas");
    canvas.width = index + 3;
    canvas.height = 5;
    const image = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve),
    );
    if (!image) throw new Error("No test picture");
    const file = new File([image], `held-${String(index)}.png`, {
      type: "image/png",
    });
    const read = file.arrayBuffer.bind(file);
    const barrier = new Promise<void>((resolve, reject) => {
      window.addEventListener(
        file.name,
        (event) => {
          if (event instanceof CustomEvent && event.detail === "fail")
            reject(new Error("Picture unreadable"));
          else resolve();
        },
        { once: true },
      );
    });
    await new Promise<void>((started) => {
      file.arrayBuffer = async () => {
        started();
        await barrier;
        return read();
      };
      const data = new DataTransfer();
      data.items.add(file);
      node.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }, id);
  return (outcome: "ready" | "fail") =>
    editor.page().evaluate(
      ({ index, result }) => {
        window.dispatchEvent(
          new CustomEvent(`held-${String(index)}.png`, { detail: result }),
        );
      },
      { index: id, result: outcome },
    );
}
