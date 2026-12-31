import { createContext } from "react";
import type { ResumeFileUpload } from "@/lib/composer/file-attachment-upload";

/**
 * How the editor beneath finishes the upload of a file chip that a restart left
 * pending. `null` where the surface uploads no files, or has no host yet.
 */
export const FileUploadResumeContext = createContext<ResumeFileUpload | null>(
  null,
);
