import { type NextRequest, NextResponse } from "next/server";
import { auth, deniedPath, type NotAdmitted } from "./auth";
import { returnPath, signInPath } from "./lib/return-path";
import { contentSecurityPolicy, NONCE_HEADER, responsePolicy } from "./security";

const PUBLIC_PATHS = [/^\/sign-in(\/|$)/, /^\/(icon\.svg|apple-icon\.png)$/, /^\/api\/auth\//, /^\/api\/health$/, /^\/api\/github\/webhook$/, /^\/api\/linear\/webhook$/, /^\/api\/slack\/(commands|interactions)$/];

export const isPublicPath = (pathname: string) => PUBLIC_PATHS.some((path) => path.test(pathname));

export function denied(url: URL, denial: NotAdmitted): Response {
  if (url.pathname.startsWith("/api/")) return new NextResponse("Sign in.", { status: 401 });
  const path = denial.kind === "signed_out" ? signInPath(returnPath(`${url.pathname}${url.search}`)) : deniedPath(denial);
  return NextResponse.redirect(new URL(path, url));
}

export async function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const pass = (rewrite?: string) => {
    const headers = new Headers(request.headers);
    headers.set(NONCE_HEADER, nonce);
    headers.set("content-security-policy", policy);
    return rewrite ? NextResponse.rewrite(new URL(rewrite, request.url), { request: { headers }, status: 503 }) : NextResponse.next({ request: { headers } });
  };
  const response = isPublicPath(request.nextUrl.pathname) ? pass() : await gate(request, pass);
  response.headers.set("content-security-policy", responsePolicy(request.nextUrl.pathname, policy));
  return response;
}

export const UNAVAILABLE_PATH = "/unavailable";

/** The session could not be read, so the gate stays shut but answers with a page the dashboard can show, not a bare 500. */
export function unavailable(url: URL, pass: (rewrite: string) => NextResponse): Response {
  if (url.pathname.startsWith("/api/")) return new NextResponse("The factory cannot check your sign-in right now.", { status: 503 });
  return pass(UNAVAILABLE_PATH);
}

async function gate(request: NextRequest, pass: (rewrite?: string) => NextResponse): Promise<Response> {
  let admission: Awaited<ReturnType<ReturnType<typeof auth>["admit"]>>;
  try {
    admission = await auth().admit(request.headers);
  } catch (error) {
    console.error(JSON.stringify({ level: "warn", component: "proxy", msg: "admission could not be read", error: error instanceof Error ? error.message : String(error) }));
    return unavailable(request.nextUrl, pass);
  }
  return admission.kind === "admitted" ? pass() : denied(request.nextUrl, admission);
}

/** `/api/llm` is the sandbox's model proxy and `/api/mcp` its MCP gateway: each authenticates by a turn token, and the gate must not buffer their bodies. */
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|api/llm/|api/mcp/).*)"] };
