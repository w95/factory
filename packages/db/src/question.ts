import { type Question, QuestionId, SANDBOX_CHOICES, SandboxQuestion, TurnId } from "@factory/core";
import { z } from "zod";

export const QuestionRow = z.strictObject({
  id: QuestionId,
  source: z.enum(["agent", "factory"]),
  text: z.string(),
  options: z.array(z.string()).max(SANDBOX_CHOICES.length),
  turn: TurnId,
  asked_at: z.iso.datetime({ offset: true }),
  sandbox: SandboxQuestion.optional(),
});
export type QuestionRow = z.infer<typeof QuestionRow>;

export const questionRow = (q: Question): QuestionRow => ({
  id: q.id,
  source: q.source,
  text: q.text,
  options: [...q.options],
  turn: q.turn,
  asked_at: q.askedAt.toISOString(),
  ...(q.sandbox && { sandbox: q.sandbox }),
});

export function questionOf(row: unknown): Question | null {
  if (row === null || row === undefined) return null;
  const { asked_at, sandbox, ...q } = QuestionRow.parse(row);
  return { ...q, askedAt: new Date(asked_at), ...(sandbox && { sandbox }) };
}
