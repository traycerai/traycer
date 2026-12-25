import type { Remote } from "../../../live/directory/rpc";
import type { TaskRef } from "../../shell/navigator";
import type { Records } from "../records";
import type { ArtifactOf } from "./useArtifact";

/** What the pages of a PDF or a presentation need for their comments. */
export interface FilePages {
  readonly remote: Remote;
  readonly task: TaskRef;
  readonly artifact: ArtifactOf<"file">;
  readonly records: Records;
  /** The file on show. A comment belongs to one exact file. */
  readonly sha256: string;
  /** `false` for an older version, which shows no comments. */
  readonly latest: boolean;
  /** The comment to land on. */
  readonly threadId: string | null;
  /** The next touch says what to comment on. */
  readonly asking: boolean;
  readonly onAsked: () => void;
  /** The file cannot be drawn here. */
  readonly onFail: () => void;
}
