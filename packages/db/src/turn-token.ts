import { TurnId } from "@factory/core";
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import type { SealingKeys } from "./sealed";

type KeyBytes = SealingKeys["current"]["bytes"];

export interface TurnTokens {
  /** Derived, never stored, so a retry hands out the same token and a scan can recompute it. */
  mint(keys: SealingKeys, turn: TurnId): string;
  /** The turn a token was made for, or null for anything these keys didn't make. The previous key still admits a running turn's token during a rotation. Constant time in the MAC. */
  turnOf(keys: SealingKeys, presented: string): TurnId | null;
}

/**
 * A family of per-turn bearer tokens: `<version>.<turn id, base64url>.<HMAC-SHA256, base64url>` under a key derived
 * from the sealing key with `info`. Two families never open each other's routes, because each has its own derived key.
 */
export function turnTokens(version: string, info: string): TurnTokens {
  const macKey = (key: KeyBytes) => Buffer.from(hkdfSync("sha256", key, Buffer.alloc(0), info, 32));
  const mac = (key: KeyBytes, turn: string) => createHmac("sha256", macKey(key)).update(`${version}\0${turn}`).digest();
  return {
    mint: (keys, turn) => `${version}.${Buffer.from(turn).toString("base64url")}.${mac(keys.current.bytes, turn).toString("base64url")}`,
    turnOf(keys, presented) {
      const [presentedVersion, encodedTurn, encodedMac, ...rest] = presented.split(".");
      if (presentedVersion !== version || !encodedTurn || !encodedMac || rest.length) return null;
      const turn = TurnId.safeParse(Buffer.from(encodedTurn, "base64url").toString("utf8"));
      if (!turn.success) return null;
      const given = Buffer.from(encodedMac, "base64url");
      const madeBy = (key: KeyBytes) => {
        const expected = mac(key, turn.data);
        return given.length === expected.length && timingSafeEqual(given, expected);
      };
      return madeBy(keys.current.bytes) || (keys.previous !== null && madeBy(keys.previous.bytes)) ? turn.data : null;
    },
  };
}
