import { expect, test } from "bun:test";
import { config, denied, isPublicPath, UNAVAILABLE_PATH, unavailable } from "./proxy";
import { contentSecurityPolicy, responsePolicy } from "./security";

test.each(["/sign-in", "/sign-in/error", "/api/auth/callback/github", "/api/health"])("lets %p through without a session", (path) => {
  expect(isPublicPath(path)).toBe(true);
});

test("the app icons are public, so the sign-in tab shows the favicon", () => {
  expect(isPublicPath("/icon.svg")).toBe(true);
  expect(isPublicPath("/apple-icon.png")).toBe(true);
  expect(isPublicPath("/icon.svg/extra")).toBe(false);
});

test("slack's two request urls are public, and nothing else under /api/slack", () => {
  expect(isPublicPath("/api/slack/commands")).toBe(true);
  expect(isPublicPath("/api/slack/interactions")).toBe(true);
  expect(isPublicPath("/api/slack/other")).toBe(false);
});

test("the webhook path is public", () => {
  expect(isPublicPath("/api/github/webhook")).toBe(true);
  expect(isPublicPath("/api/github/webhook/extra")).toBe(false);
  expect(isPublicPath("/api/linear/webhook")).toBe(true);
  expect(isPublicPath("/api/linear/webhook/extra")).toBe(false);
  expect(isPublicPath("/api/github")).toBe(false);
});

test.each(["/", "/jobs", "/sign-in-later", "/api/healthz", "/api/jobs", "/api/auth"])("gates %p", (path) => {
  expect(isPublicPath(path)).toBe(false);
});

test("a signed-out page request goes to sign-in and comes back to the page, and a refused one goes to the refusal page", () => {
  const page = denied(new URL("http://factory.test/jobs/dashboard:1?tab=log"), { kind: "signed_out" });
  expect([page.status, page.headers.get("location")]).toEqual([307, "http://factory.test/sign-in?next=%2Fjobs%2Fdashboard%3A1%3Ftab%3Dlog"]);
  expect(denied(new URL("http://factory.test/account/link/slack"), { kind: "signed_out" }).headers.get("location")).toBe("http://factory.test/sign-in?next=%2Faccount%2Flink%2Fslack");
  expect(denied(new URL("http://factory.test/"), { kind: "signed_out" }).headers.get("location")).toBe("http://factory.test/sign-in");
  const refused = denied(new URL("http://factory.test/"), { kind: "refused", refusal: { reason: "not_invited", githubLogin: "hubot" } });
  expect(refused.headers.get("location")).toBe("http://factory.test/sign-in/error?error=not_invited");
});

test("a signed-out API request, such as the live feed, gets a 401 instead of a redirect", () => {
  const response = denied(new URL("http://factory.test/api/jobs/dashboard:1/stream"), { kind: "signed_out" });
  expect([response.status, response.headers.get("location")]).toEqual([401, null]);
});

test("the page policy runs only nonced scripts, cannot be framed, and posts forms only to itself, GitHub, and the link providers a link form redirects to", () => {
  const directives = Object.fromEntries(
    contentSecurityPolicy("abc123", false)
      .split("; ")
      .map((directive) => [directive.split(" ")[0], directive.split(" ").slice(1).join(" ")]),
  );
  expect(directives).toMatchObject({
    "script-src": "'self' 'nonce-abc123' 'strict-dynamic'",
    "frame-ancestors": "'none'",
    "base-uri": "'self'",
    "object-src": "'none'",
    "form-action": "'self' https://github.com https://slack.com https://linear.app",
    "connect-src": "'self'",
  });
  expect(contentSecurityPolicy("abc123", true)).toContain("'unsafe-eval'");
});

test("the gate runs on every path but the model proxy, which authenticates by turn token", () => {
  const gated = (path: string) => config.matcher.some((pattern) => new RegExp(`^${pattern}$`).test(path));
  expect(["/", "/jobs", "/api/jobs/x/stream", "/api/llmx", "/api/llm"].filter(gated)).toEqual(["/", "/jobs", "/api/jobs/x/stream", "/api/llmx", "/api/llm"]);
  expect(["/api/llm/v1/messages", "/api/llm/api/hello"].filter(gated)).toEqual([]);
});

test("a screenshot opened as its own page gets a policy that loads and runs nothing; every other path keeps the page policy", () => {
  const page = contentSecurityPolicy("abc123", false);
  expect(responsePolicy(`/api/jobs/${encodeURIComponent("dashboard:1")}/screenshots/${"a".repeat(40)}`, page)).toBe("default-src 'none'; sandbox");
  expect(responsePolicy(`/api/jobs/${encodeURIComponent("dashboard:1")}/attachments/${"a".repeat(64)}`, page), "a person's attached file gets the same").toBe("default-src 'none'; sandbox");
  for (const path of ["/jobs/dashboard:1", "/api/jobs/dashboard:1/stream", "/api/jobs/dashboard:1/screenshots", "/api/jobs/x/screenshots/a/b", "/api/jobs/x/attachments", "/api/jobs/x/attachments/a/b"]) expect(responsePolicy(path, page), path).toBe(page);
});

test("when the session cannot be read, a page request shows the unavailable page and an API request gets a 503, never a pass", () => {
  const rewrites: string[] = [];
  const pass = (rewrite: string) => {
    rewrites.push(rewrite);
    return new Response(null, { status: 503 }) as never;
  };
  expect(unavailable(new URL("http://factory.test/jobs?tab=log"), pass).status).toBe(503);
  expect(rewrites).toEqual([UNAVAILABLE_PATH]);
  const api = unavailable(new URL("http://factory.test/api/board/stream"), pass);
  expect(api.status).toBe(503);
  expect(rewrites).toHaveLength(1);
});
