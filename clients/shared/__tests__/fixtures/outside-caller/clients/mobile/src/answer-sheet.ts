import { AnswerBook } from "../../shared/host-transport/answer-book";

const book = new AnswerBook();

export function noteHost(hostId: string): void {
  book.note(hostId);
}
