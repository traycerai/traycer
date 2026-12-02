import { AnswerBook } from "../../../shared/host-transport/answer-book";

const book = new AnswerBook();

export function showHost(hostId: string): void {
  book.remember(`${hostId}:panel`);
}
