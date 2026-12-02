import { AnswerDirectory } from "./answer-directory";

const directory = new AnswerDirectory();

export function noteHost(hostId: string): void {
  directory.remember(`${hostId}:x`);
}
