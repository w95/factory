import { describe, expect, test } from "bun:test";
import { memoryGb, memoryNoteText, raisedText } from "./memory-limit-text";

describe("the memory note's words", () => {
  test("GB round down to a tenth and drop a whole number's .0", () => {
    expect(memoryGb(8192)).toBe("8 GB");
    expect(memoryGb(3328)).toBe("3.2 GB");
    expect(memoryGb(1023)).toBe("0.9 GB");
  });

  test("names every runtime that was raised, the first in full", () => {
    expect(raisedText([{ runtime: "node", askedMb: 8192 }])).toBe("set Node's memory limit to 8 GB");
    expect(raisedText([{ runtime: "node", askedMb: 8192 }, { runtime: "jvm", askedMb: 6144 }, { runtime: "go", askedMb: 5120 }])).toBe("set Node's memory limit to 8 GB, the JVM's to 6 GB and Go's to 5 GB");
  });

  test("the Inbox sentence gives the sandbox's size and what its builds get", () => {
    expect(memoryNoteText({ plan: "2c-4g", raised: [{ runtime: "node", askedMb: 8192, limitMb: 3328 }] })).toBe("A command set Node's memory limit to 8 GB. This repo's sandbox (2 CPU, 4 GB) gives its builds 3.2 GB.");
    expect(memoryNoteText({ plan: "1c-2g", raised: [{ runtime: "go", askedMb: 4096, limitMb: 1280 }] })).toBe("A command set Go's memory limit to 4 GB. This repo's sandbox (1 CPU, 2 GB) gives its builds 1.2 GB.");
  });
});
