/**
 * Session management: stateless, HMAC-signed cookies. PINs are hashed with scrypt.
 */
import "server-only";
import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { env } from "./env";
import type { Role, LanguageCode } from "@server/db/schema";

export const SESSION_COOKIE = "cvai_session";

export interface Session {
  userId: string;
  role: Role;
  language: LanguageCode;
  name?: string | null;
  province?: string | null;
  anonymous: boolean;
  /** Issued at, in milliseconds. Compared against the account's session epoch so a signed token can be revoked. */
  iat: number;
  exp: number;
}

const globalSecret = globalThis as unknown as { __cvaiSecret?: string };
function secret(): string {
  if (env.sessionSecret) return env.sessionSecret;
  if (env.isProd) throw new Error("SESSION_SECRET must be set in production");
  if (globalSecret.__cvaiSecret) return globalSecret.__cvaiSecret;
  if (env.isTest) return (globalSecret.__cvaiSecret = "test-secret");
  // Development: persist a generated secret so sessions survive server restarts.
  const file = path.resolve(process.cwd(), env.dataDir, ".session-secret");
  try {
    globalSecret.__cvaiSecret = fs.readFileSync(file, "utf8").trim();
  } catch {
    const generated = randomBytes(32).toString("hex");
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, generated, { mode: 0o600 });
    } catch {
      /* read-only filesystem: fall back to an in-memory secret */
    }
    globalSecret.__cvaiSecret = generated;
  }
  return globalSecret.__cvaiSecret;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url").toString("utf8");
const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");

export function encodeSession(session: Omit<Session, "exp" | "iat">, now = Date.now()): string {
  const exp = now + env.sessionTtlHours * 3600 * 1000;
  const payload = b64(JSON.stringify({ ...session, iat: now, exp }));
  return `${payload}.${sign(payload)}`;
}

export function decodeSession(token: string | undefined | null): Session | null {
  if (!token) return null;
  const idx = token.lastIndexOf(".");
  if (idx <= 0) return null;
  const payload = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  const expected = sign(payload);
  if (sig.length !== expected.length) return null;
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(unb64(payload)) as Session;
    if (!parsed.userId || !parsed.role || parsed.exp < Date.now()) return null;
    // Tokens minted before `iat` existed are treated as issued at the start of
    // their own lifetime, so they expire normally rather than being revoked en masse.
    if (typeof parsed.iat !== "number") parsed.iat = parsed.exp - env.sessionTtlHours * 3600 * 1000;
    return parsed;
  } catch {
    return null;
  }
}

export function sessionFromRequest(req: NextRequest): Session | null {
  const bearer = req.headers.get("authorization");
  if (bearer?.startsWith("Bearer ")) return decodeSession(bearer.slice(7));
  return decodeSession(req.cookies.get(SESSION_COOKIE)?.value);
}

/** For server components / server actions. */
export async function getSession(): Promise<Session | null> {
  const store = await cookies();
  return decodeSession(store.get(SESSION_COOKIE)?.value);
}

export function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: env.isProd,
    path: "/",
    maxAge: env.sessionTtlHours * 3600,
  };
}

/**
 * PIN hashing. The cost is written into the stored value, so raising it later
 * does not invalidate the PINs already set: an old hash keeps verifying at the
 * cost it was created with, and is rewritten at the new cost on next change.
 *
 * Format: `scrypt$<N>$<salt hex>$<hash hex>`. The original `salt:hash` form is
 * still accepted and read at the cost that produced it.
 */
const LEGACY_COST = 16384;

/**
 * The work factor is deliberately high, so it must never run on the event loop.
 *
 * A PIN is four to twelve digits. That is a tiny keyspace, so if a hash ever
 * leaks, the only thing standing between an attacker and every account is the
 * cost of one derivation — which is why N is 2^17 and must stay there.
 *
 * The consequence is that one derivation is expensive: measured on this
 * platform, 377 ms of CPU and 128 MB of memory. `scryptSync` spends that on the
 * event loop, which in Node means the whole process stops: no other request is
 * served, no timer fires, no database callback runs. Sign-in is a public,
 * unauthenticated endpoint, so three attempts a second were enough to freeze
 * the platform — including `/urgence` and every danger-sign escalation already
 * in flight. A health service that an outsider can silence with a loop of login
 * attempts is not a health service.
 *
 * So two changes, and both are needed:
 *
 *  1. **Asynchronous.** `scrypt` runs on the libuv thread pool, so the event
 *     loop keeps serving while a PIN is checked.
 *  2. **Bounded concurrency.** The thread pool would otherwise let four
 *     derivations run at once, which is 512 MB — enough to be killed on a
 *     512 MB instance. A semaphore holds it to two, and the rest queue. Queuing
 *     is the correct answer: a slow sign-in under attack is survivable, an
 *     out-of-memory kill is not.
 */
const MAX_CONCURRENT_DERIVATIONS = 2;
let activeDerivations = 0;
const derivationQueue: Array<() => void> = [];

function acquireDerivationSlot(): Promise<void> {
  if (activeDerivations < MAX_CONCURRENT_DERIVATIONS) {
    activeDerivations += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => derivationQueue.push(resolve));
}

function releaseDerivationSlot(): void {
  const next = derivationQueue.shift();
  if (next) {
    next();
    return;
  }
  activeDerivations -= 1;
}

async function derive(pin: string, salt: string, cost: number): Promise<Buffer> {
  await acquireDerivationSlot();
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      // 128 * N * r bytes are needed; the default 32 MB ceiling is too low above N=16384.
      scrypt(pin, salt, 32, { N: cost, r: 8, p: 1, maxmem: 256 * cost * 8 }, (err, key) => {
        if (err) reject(err);
        else resolve(key);
      });
    });
  } finally {
    releaseDerivationSlot();
  }
}

export async function hashPin(pin: string, cost = env.auth.scryptCost): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await derive(pin, salt, cost);
  return `scrypt$${cost}$${salt}$${key.toString("hex")}`;
}

export async function verifyPin(pin: string, stored: string | null | undefined): Promise<boolean> {
  /*
   * An unknown account costs the same as a known one.
   *
   * Returning early when `stored` is null skipped the derivation entirely, so a
   * sign-in attempt against an unregistered number answered in about a
   * millisecond while a registered one took the best part of a second. That
   * difference is a phone-number oracle, and on this platform the answer to
   * "is this number registered" tells an outsider that a particular person uses
   * a health service — which is exactly the fact the encryption and the blind
   * index exist to protect.
   *
   * So the work is done either way, against a throwaway salt, and the result is
   * thrown away. The decoy derivation runs at the configured cost so the two
   * paths take the same time.
   */
  if (!stored) {
    await derive(pin, DECOY_SALT, env.auth.scryptCost);
    return false;
  }
  let salt: string, hash: string, cost: number;
  if (stored.startsWith("scrypt$")) {
    const [, n, s, h] = stored.split("$");
    cost = Number(n);
    salt = s;
    hash = h;
    if (!Number.isFinite(cost) || !salt || !hash) {
      await derive(pin, DECOY_SALT, env.auth.scryptCost);
      return false;
    }
  } else {
    [salt, hash] = stored.split(":");
    cost = LEGACY_COST;
    if (!salt || !hash) {
      await derive(pin, DECOY_SALT, env.auth.scryptCost);
      return false;
    }
  }
  const candidate = await derive(pin, salt, cost);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

/** A fixed salt for the decoy derivation above. It protects nothing and needs no secrecy. */
const DECOY_SALT = "00000000000000000000000000000000";

/** True when a stored hash was made at a lower cost than the one now configured. */
export function needsRehash(stored: string | null | undefined): boolean {
  if (!stored) return false;
  if (!stored.startsWith("scrypt$")) return true;
  return Number(stored.split("$")[1]) < env.auth.scryptCost;
}
