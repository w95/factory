import { assessmentInputSchema, normalizeAssessment, REPORTED_STAGES, SCREENSHOT_LIMITS, ScreenshotClaims } from "@factory/core";
import { LargerSandboxRequest, PrRequest, StageReport, SUMMARY_MAX, TEXT_MAX, TITLE_MAX } from "@factory/events";
import { createConnection } from "node:net";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { CHECKOUT_ENV, REPORT_SOCKET_ENV, type ReportReply, type ReportRequest, SCREENSHOTS_ENV } from "../protocol";
import { checkoutRecipeIssue } from "./recipe-gate";
import { screenshotIssue } from "./screenshot-check";

const NOT_LISTENING = "The factory is not listening. End your turn.";

const screenshotsDescription = (dir: string | undefined) =>
  dir
    ? `PNG screenshots of the visible changes, each with a caption. Save each file directly in ${dir}, at most ${SCREENSHOT_LIMITS.fileBytes / 1024 / 1024} MiB each. That directory is outside your checkout and never committed.`
    : "Screenshots are not available in this turn. Leave this out.";

// Flat object schemas: the model API refuses a top-level oneOf, so the waiting-needs-a-question rule is checked by StageReport after the call.
const tools = (screenshotDir: string | undefined) => [
  {
    name: "report_stage",
    description:
      "Report the job's current stage. Call it at every stage change. For stage waiting, also pass a question with 2 or 3 options for the owner, then end your turn.",
    inputSchema: {
      type: "object",
      properties: {
        stage: { type: "string", enum: [...REPORTED_STAGES] },
        summary: { type: "string", maxLength: SUMMARY_MAX, description: "One or two sentences on what you are doing or found." },
        question: {
          type: "object",
          description: "Only for stage waiting: what you need the owner to decide.",
          properties: {
            text: { type: "string", maxLength: SUMMARY_MAX },
            options: { type: "array", items: { type: "string", maxLength: TITLE_MAX }, minItems: 2, maxItems: 3 },
          },
          required: ["text", "options"],
          additionalProperties: false,
        },
      },
      required: ["stage", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "request_pr",
    description: "Ask the factory to open a pull request for the work in this checkout. Call it once, when the work is done and checks pass. Then end your turn.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 200 },
        body: { type: "string", maxLength: TEXT_MAX },
        assessment: { ...z.toJSONSchema(assessmentInputSchema, { io: "input", unrepresentable: "any" }), description: "Your assessment of the work: the factory decides whether to merge from it." },
        screenshots: { ...z.toJSONSchema(ScreenshotClaims, { io: "input", unrepresentable: "any" }), description: screenshotsDescription(screenshotDir) },
      },
      required: ["title", "body", "assessment"],
      additionalProperties: false,
    },
  },
  {
    name: "request_larger_sandbox",
    description:
      "Ask the owner for a larger sandbox. Call it only when this sandbox is too small for the work: a build or test run ran out of memory, or the work needs more CPUs or memory than this sandbox has. Never call it to go faster. The factory saves your files, stops this turn and asks the owner; end your turn right after the call.",
    inputSchema: {
      type: "object",
      properties: {
        reason: { type: "string", minLength: 1, maxLength: SUMMARY_MAX, description: "What ran out and the evidence: the command, the error, and the memory or CPU it needed." },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  },
] as const;

const ENDS_TURN = "The factory will stop this turn and ask the owner for a larger sandbox. Do no more work: end your turn now.";

const PrRequestArgs = z
  .strictObject({ title: PrRequest.shape.title, body: PrRequest.shape.body, assessment: assessmentInputSchema, screenshots: ScreenshotClaims.optional() })
  .transform(({ assessment, screenshots, ...rest }) => PrRequest.parse({ ...rest, assessment: normalizeAssessment(assessment), ...(screenshots?.length ? { screenshots } : {}) }));

const text = (message: string, isError = false) => ({ content: [{ type: "text", text: message }], ...(isError ? { isError: true } : {}) });

function toRequest(name: unknown, args: unknown): ReportRequest | string {
  const parsed =
    name === "report_stage"
      ? StageReport.safeParse(args)
      : name === "request_pr"
        ? PrRequestArgs.safeParse(args)
        : name === "request_larger_sandbox"
          ? LargerSandboxRequest.safeParse(args)
          : null;
  if (!parsed) return `There is no tool ${JSON.stringify(name)}.`;
  if (!parsed.success) return `Invalid arguments: ${z.prettifyError(parsed.error)}`;
  if (name === "report_stage") return { tool: "report_stage", args: parsed.data as StageReport };
  if (name === "request_pr") return { tool: "request_pr", args: parsed.data as PrRequest };
  return { tool: "request_larger_sandbox", args: parsed.data as LargerSandboxRequest };
}

function ask(socket: string, request: ReportRequest): Promise<ReportReply> {
  return new Promise((resolve) => {
    let buffered = "";
    process.chdir(dirname(socket));
    const connection = createConnection({ path: basename(socket) }, () => connection.write(`${JSON.stringify(request)}\n`));
    connection.setEncoding("utf8");
    connection.on("data", (data: string) => (buffered += data));
    connection.on("error", () => resolve({ ok: false, error: NOT_LISTENING }));
    connection.on("close", () => {
      try {
        resolve(JSON.parse(buffered.trim()) as ReportReply);
      } catch {
        resolve({ ok: false, error: NOT_LISTENING });
      }
    });
  });
}

async function call(params: { name?: unknown; arguments?: unknown }) {
  const request = toRequest(params.name, params.arguments ?? {});
  if (typeof request === "string") return text(request, true);
  if (request.tool === "request_pr") {
    const issue = checkoutRecipeIssue(process.env[CHECKOUT_ENV]) ?? screenshotIssue(process.env[SCREENSHOTS_ENV], request.args.screenshots ?? []);
    if (issue) return text(issue, true);
  }
  const socket = process.env[REPORT_SOCKET_ENV];
  if (!socket) return text(NOT_LISTENING, true);
  const reply = await ask(socket, request);
  if (!reply.ok) return text(reply.error, true);
  return text(request.tool === "request_larger_sandbox" ? `Recorded as event ${reply.seq}. ${ENDS_TURN}` : `Recorded as event ${reply.seq}.`);
}

const send = (frame: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);

async function handle(message: { id?: string | number; method?: string; params?: Record<string, unknown> }) {
  if (message.id === undefined || message.method === undefined) return;
  const { id, method, params = {} } = message;
  switch (method) {
    case "initialize":
      return send({ id, result: { protocolVersion: params.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "factory", version: "1.0.0" } } });
    case "ping":
      return send({ id, result: {} });
    case "tools/list":
      return send({ id, result: { tools: tools(process.env[SCREENSHOTS_ENV]) } });
    case "tools/call":
      return send({ id, result: await call(params) });
    default:
      return send({ id, error: { code: -32601, message: `${method} is not supported` } });
  }
}

createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (typeof message === "object" && message !== null) void handle(message as Parameters<typeof handle>[0]);
});
