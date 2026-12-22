import { describe, expect, test } from "bun:test";
import { TurnId } from "@factory/core";
import { bundlePaths, DRIVER_PROTOCOL, fingerprintOf, FOLLOW_EXIT, LoginText, mcpServerUrl, rootOfBundle, secretValuesOf, spentAuth, SpentAuth, spentInput, StoredTurnInput, TurnInput } from "./protocol";

const turn = TurnId.parse("turn_protocol");
const base = { protocol: DRIVER_PROTOCOL, turn_id: turn, input_id: turn, prompt: "p", resume: null, cwd: "/workspace/demo", model: null };
const TOKEN = `sk-ant-oat01-${"Tk_9-".repeat(16)}`;

describe("protocol", () => {
  test("a turn's MCP token is a secret of its input, and the spent input keeps the servers without it", () => {
    const token = `smt1.dHVybg.${"A".repeat(43)}`;
    const auth = { kind: "api_key" as const, value: "k".repeat(40) };
    const input = TurnInput.parse({ ...base, harness: "codex", auth, mcp: { base_url: "https://factory.test/api/mcp", token, servers: ["linear"] } });
    expect(secretValuesOf(input)).toEqual([auth.value, token]);
    const spent = spentInput(input);
    expect(JSON.stringify(spent)).not.toContain(token);
    expect(StoredTurnInput.parse(spent).mcp as unknown).toEqual({ base_url: "https://factory.test/api/mcp", token: null, servers: ["linear"] });
    expect(secretValuesOf(spent)).toEqual([]);
    expect(TurnInput.safeParse({ ...base, harness: "codex", auth }).success, "a turn with no servers carries no mcp field").toBe(true);
    for (const mcp of [{ base_url: "https://factory.test/api/mcp", token: `sft1.dHVybg.${"A".repeat(43)}`, servers: ["linear"] }, { base_url: "https://factory.test/api/mcp", token, servers: [] }, { base_url: "https://factory.test/api/mcp", token, servers: ["factory"] }])
      expect(TurnInput.safeParse({ ...base, harness: "codex", auth, mcp }).success).toBe(false);
    expect(mcpServerUrl("https://factory.test/api/mcp/", "linear")).toBe("https://factory.test/api/mcp/linear");
  });

  test("follow's exit codes never collide with a shell's own (1, 2, 126, 127, 137) or with each other", () => {
    const codes = Object.values(FOLLOW_EXIT);
    for (const shell of [1, 2, 126, 127, 137]) expect(codes).not.toContain(shell as never);
    expect(new Set(codes).size).toBe(codes.length);
  });

  test("the driver finds the root the host installed it under", () => {
    expect(rootOfBundle(bundlePaths("/opt/factory", "abc123def456").driver)).toBe("/opt/factory");
  });

  test("a fingerprint's prefix never splits an astral character, so its UTF-8 is the first bytes of the secret's", () => {
    for (const value of [`ab\u{1F600}cd\u{1F600}${"x".repeat(30)}`, `\u{1F600}${"\u{10FFFF}".repeat(10)}`, `sk-ant-api03-${"k".repeat(40)}`]) {
      const { prefix, bytes } = fingerprintOf(value);
      expect(Array.from(prefix)).toEqual(Array.from(value).slice(0, 6));
      expect(Buffer.from(value).subarray(0, Buffer.byteLength(prefix)).equals(Buffer.from(prefix))).toBe(true);
      expect(bytes).toBe(Buffer.byteLength(value));
    }
    expect(SpentAuth.safeParse({ kind: "spent", was: "api_key", secrets: [{ ...fingerprintOf("x".repeat(30)), prefix: "1234567" }], login_sha256: null }).success).toBe(false);
  });

  test("a login file's spent input keeps a fingerprint of every one of its secrets, even past 256", () => {
    const tokens = Array.from({ length: 1_000 }, (_, i) => `token-${String(i).padStart(4, "0")}-${"t".repeat(20)}`);
    const text = LoginText.parse(JSON.stringify({ tokens }));
    const spent = spentAuth({ kind: "file", text });
    expect(spent.secrets.map((s) => s.sha256)).toEqual(tokens.map((t) => fingerprintOf(t).sha256));
    const densest = LoginText.parse(JSON.stringify(Array.from({ length: 2_800 }, (_, i) => `${String(i).padStart(4, "0")}${"d".repeat(16)}`)));
    expect(spentAuth({ kind: "file", text: densest }).secrets).toHaveLength(2_800);
  });
});

describe("a turn's credential", () => {
  test("a Claude turn takes a setup token, and the token is a secret to redact", () => {
    const input = TurnInput.parse({ ...base, harness: "claude", auth: { kind: "oauth_token", value: TOKEN } });
    expect(input.auth).toEqual({ kind: "oauth_token", value: TOKEN });
    expect(secretValuesOf(input)).toEqual([TOKEN]);
  });

  test("a token of the wrong shape is refused before it reaches the sandbox", () => {
    for (const value of ["sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "sk-ant-oat01-short", `${TOKEN} `]) expect(TurnInput.safeParse({ ...base, harness: "claude", auth: { kind: "oauth_token", value } }).success, value).toBe(false);
  });

  test("a harness other than Claude refuses a setup token", () => {
    for (const harness of ["codex", "cursor", "grok"]) {
      const parsed = TurnInput.safeParse({ ...base, harness, auth: { kind: "oauth_token", value: TOKEN } });
      expect(parsed.success, harness).toBe(false);
      expect(parsed.error?.issues[0]?.path).toEqual(["auth", "kind"]);
    }
  });
});
