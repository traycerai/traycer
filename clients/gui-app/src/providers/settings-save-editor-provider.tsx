import { useState, type ReactNode } from "react";
import {
  SettingsSaveEditorContext,
  newSettingsSaveEditor,
} from "@/providers/settings-save-editor-context";

/** Makes every settings save beneath it one editor's. */
export function SettingsSaveEditorProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  const [editor] = useState(newSettingsSaveEditor);
  return (
    <SettingsSaveEditorContext.Provider value={editor}>
      {props.children}
    </SettingsSaveEditorContext.Provider>
  );
}
