import { describe, expect, test } from "bun:test";
import { raisedMemoryLimits, sandboxMemoryLimitMb } from "./memory-limit";
import { SANDBOX_PLANS, sandboxMemoryEnv } from "./sandbox-plan";

const LIMIT = sandboxMemoryLimitMb("2c-4g");

describe("raisedMemoryLimits", () => {
  test("the factory's limit is the number every runtime is handed", () => {
    expect(LIMIT).toBe(3328);
    for (const plan of SANDBOX_PLANS) expect(sandboxMemoryEnv(plan).NODE_OPTIONS).toBe(`--max-old-space-size=${sandboxMemoryLimitMb(plan)}`);
  });

  test("a Node heap above the limit is a raise, as a flag or inside NODE_OPTIONS", () => {
    expect(raisedMemoryLimits("node --max-old-space-size=8192 build.js", LIMIT)).toEqual([{ runtime: "node", askedMb: 8192, limitMb: LIMIT }]);
    expect(raisedMemoryLimits('NODE_OPTIONS="--max-old-space-size=6144" bun run typecheck', LIMIT)).toEqual([{ runtime: "node", askedMb: 6144, limitMb: LIMIT }]);
    expect(raisedMemoryLimits("node --max_old_space_size 4096 x.js", LIMIT)).toEqual([{ runtime: "node", askedMb: 4096, limitMb: LIMIT }]);
  });

  test("JVM sizes read their suffix, and a bare number is bytes", () => {
    expect(raisedMemoryLimits("java -Xmx8g -jar app.jar", LIMIT)).toEqual([{ runtime: "jvm", askedMb: 8192, limitMb: LIMIT }]);
    expect(raisedMemoryLimits("java -Xmx4096m -jar app.jar", LIMIT)).toEqual([{ runtime: "jvm", askedMb: 4096, limitMb: LIMIT }]);
    expect(raisedMemoryLimits("java -Xmx5000000k", LIMIT)).toEqual([{ runtime: "jvm", askedMb: 4883, limitMb: LIMIT }]);
    expect(raisedMemoryLimits(`java -Xmx${8 * 1024 ** 3}`, LIMIT)).toEqual([{ runtime: "jvm", askedMb: 8192, limitMb: LIMIT }]);
    expect(raisedMemoryLimits('JAVA_TOOL_OPTIONS="-XX:MaxRAM=16G" gradle build', LIMIT)).toEqual([{ runtime: "jvm", askedMb: 16384, limitMb: LIMIT }]);
  });

  test("GOMEMLIMIT reads its IEC units and bare bytes", () => {
    expect(raisedMemoryLimits("GOMEMLIMIT=6GiB go test ./...", LIMIT)).toEqual([{ runtime: "go", askedMb: 6144, limitMb: LIMIT }]);
    expect(raisedMemoryLimits("export GOMEMLIMIT=4000MiB && go build", LIMIT)).toEqual([{ runtime: "go", askedMb: 4000, limitMb: LIMIT }]);
    expect(raisedMemoryLimits(`GOMEMLIMIT=${5 * 1024 ** 3} go build`, LIMIT)).toEqual([{ runtime: "go", askedMb: 5120, limitMb: LIMIT }]);
  });

  test("a value at or below the limit is not a raise", () => {
    expect(raisedMemoryLimits(`node --max-old-space-size=${LIMIT} a.js`, LIMIT)).toEqual([]);
    expect(raisedMemoryLimits("java -Xmx2g GOMEMLIMIT=1GiB", LIMIT)).toEqual([]);
    expect(raisedMemoryLimits("bun run build", LIMIT)).toEqual([]);
  });

  test("one entry per runtime with its largest ask, in runtime order", () => {
    expect(raisedMemoryLimits("GOMEMLIMIT=5GiB java -Xmx4g -Xmx12g; node --max-old-space-size=5000 && node --max-old-space-size=9000", LIMIT)).toEqual([
      { runtime: "node", askedMb: 9000, limitMb: LIMIT },
      { runtime: "jvm", askedMb: 12288, limitMb: LIMIT },
      { runtime: "go", askedMb: 5120, limitMb: LIMIT },
    ]);
  });

  test("unparseable or lookalike text is ignored, never an error", () => {
    for (const command of ["node --max-old-space-size=lots", "java -Xmx8x", "GOMEMLIMIT=off", "GOMEMLIMIT=8.5GiB", "java -Xmx8.5g", "echo foo-Xmx9g", "MY_GOMEMLIMIT=9GiB", "node --max-old-space-size=", "java -Xmx99999999999999999999g", ""]) {
      expect(raisedMemoryLimits(command, LIMIT)).toEqual([]);
    }
  });
});
