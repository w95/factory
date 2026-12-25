import { type Question, QuestionId, SANDBOX_QUESTION_CAUSES, SandboxPlan, TurnId } from "@factory/core";
import { z } from "zod";

export const QuestionRow = z.strictObject({
  id: QuestionId,
  source: z.enum(["agent", "factory"]),
  text: z.string(),
  options: z.array(z.string()).max(3),
  turn: TurnId,
  asked_at: z.iso.datetime({ offset: true }),
  sandbox: z.strictObject({ cause: z.enum(SANDBOX_QUESTION_CAUSES), plan: SandboxPlan.nullable() }).optional(),
});
export type QuestionRow = z.infer<typeof QuestionRow>;

export const questionRow = (q: Question): QuestionRow => ({
  id: q.id,
  source: q.source,
  text: q.text,
  options: [...q.options],
  turn: q.turn,
  asked_at: q.askedAt.toISOString(),
  ...(q.sandbox && { sandbox: { cause: q.sandbox.cause, plan: q.sandbox.plan } }),
});

export function questionOf(row: unknown): Question | null {
  if (row === null || row === undefined) return null;
  const { asked_at, sandbox, ...q } = QuestionRow.parse(row);
  return { ...q, askedAt: new Date(asked_at), ...(sandbox && { sandbox }) };
}
