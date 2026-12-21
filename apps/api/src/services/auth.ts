import { SignJWT, jwtVerify } from "jose";
import { v4 as uuid } from "uuid";
import { env } from "../config.js";
import { db, nowIso } from "../db.js";
import { hashSecret, randomOtp, randomToken, sha256, verifySecret } from "../lib/crypto.js";
import { AppError } from "../lib/errors.js";
import { audit } from "../lib/notify.js";

const accessKey = new TextEncoder().encode(env.jwtAccessSecret);

export type PublicUser = {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  kycStatus: string;
  hasPin: boolean;
  trustScore: number;
  dailyLimitKobo: number;
  accountNumber: string;
  balanceKobo: number;
};

type UserRow = {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  password_hash: string;
  pin_hash: string | null;
  email_verified: number;
  kyc_status: string;
  trust_score: number;
  daily_limit_kobo: number;
};

export function toPublicUser(userId: string): PublicUser {
  const row = db
    .prepare(
      `SELECT u.id, u.full_name, u.email, u.phone, u.pin_hash, u.kyc_status, u.trust_score, u.daily_limit_kobo,
              w.account_number, w.balance_kobo
       FROM users u JOIN wallets w ON w.user_id = u.id
       WHERE u.id = ?`,
    )
    .get(userId) as
    | {
        id: string;
        full_name: string;
        email: string;
        phone: string;
        pin_hash: string | null;
        kyc_status: string;
        trust_score: number;
        daily_limit_kobo: number;
        account_number: string;
        balance_kobo: number;
      }
    | undefined;

  if (!row) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found");
  }

  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    kycStatus: row.kyc_status,
    hasPin: Boolean(row.pin_hash),
    trustScore: row.trust_score,
    dailyLimitKobo: row.daily_limit_kobo,
    accountNumber: row.account_number,
    balanceKobo: row.balance_kobo,
  };
}

export async function issueAccessToken(userId: string, sessionId: string): Promise<string> {
  return new SignJWT({ sid: sessionId })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${env.accessTtlSeconds}s`)
    .sign(accessKey);
}

export async function verifyAccessToken(token: string): Promise<{ userId: string; sessionId: string }> {
  try {
    const { payload } = await jwtVerify(token, accessKey);
    if (!payload.sub || typeof payload.sid !== "string") {
      throw new Error("invalid");
    }
    const session = db
      .prepare("SELECT revoked, expires_at FROM sessions WHERE id = ? AND user_id = ?")
      .get(payload.sid, payload.sub) as { revoked: number; expires_at: string } | undefined;
    if (!session || session.revoked || session.expires_at < nowIso()) {
      throw new Error("revoked");
    }
    return { userId: payload.sub, sessionId: payload.sid };
  } catch {
    throw new AppError(401, "UNAUTHENTICATED", "Please sign in again");
  }
}

export async function createSession(userId: string, deviceId: string): Promise<{
  accessToken: string;
  refreshToken: string;
  sessionId: string;
}> {
  const sessionId = uuid();
  const refreshToken = randomToken();
  const expires = new Date(Date.now() + env.refreshTtlSeconds * 1000).toISOString();
  db.prepare(
    `INSERT INTO sessions (id, user_id, refresh_hash, device_id, expires_at, revoked)
     VALUES (?, ?, ?, ?, ?, 0)`,
  ).run(sessionId, userId, sha256(refreshToken), deviceId, expires);
  const accessToken = await issueAccessToken(userId, sessionId);
  return { accessToken, refreshToken, sessionId };
}

export async function rotateRefreshToken(refreshToken: string): Promise<{
  accessToken: string;
  refreshToken: string;
  userId: string;
}> {
  const hash = sha256(refreshToken);
  const session = db
    .prepare("SELECT * FROM sessions WHERE refresh_hash = ? AND revoked = 0")
    .get(hash) as
    | { id: string; user_id: string; expires_at: string; device_id: string | null }
    | undefined;
  if (!session || session.expires_at < nowIso()) {
    throw new AppError(401, "UNAUTHENTICATED", "Please sign in again");
  }
  const nextRefresh = randomToken();
  db.prepare("UPDATE sessions SET refresh_hash = ? WHERE id = ?").run(sha256(nextRefresh), session.id);
  const accessToken = await issueAccessToken(session.user_id, session.id);
  return { accessToken, refreshToken: nextRefresh, userId: session.user_id };
}

export function revokeSession(sessionId: string): void {
  db.prepare("UPDATE sessions SET revoked = 1 WHERE id = ?").run(sessionId);
}

export async function createOtp(params: {
  userId?: string;
  destination: string;
  purpose: string;
}): Promise<string> {
  const code = randomOtp();
  db.prepare(
    `INSERT INTO otps (id, user_id, destination, purpose, code_hash, expires_at, consumed)
     VALUES (?, ?, ?, ?, ?, ?, 0)`,
  ).run(
    uuid(),
    params.userId ?? null,
    params.destination,
    params.purpose,
    sha256(code),
    new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  );
  return code;
}

export function consumeOtp(destination: string, purpose: string, code: string): void {
  const row = db
    .prepare(
      `SELECT id, code_hash, expires_at, consumed FROM otps
       WHERE destination = ? AND purpose = ? ORDER BY expires_at DESC LIMIT 1`,
    )
    .get(destination, purpose) as
    | { id: string; code_hash: string; expires_at: string; consumed: number }
    | undefined;
  if (!row || row.consumed || row.expires_at < nowIso() || row.code_hash !== sha256(code)) {
    throw new AppError(400, "INVALID_OTP", "Invalid or expired verification code");
  }
  db.prepare("UPDATE otps SET consumed = 1 WHERE id = ?").run(row.id);
}

export async function requirePin(userId: string, pin: string): Promise<void> {
  const user = db.prepare("SELECT pin_hash FROM users WHERE id = ?").get(userId) as
    | { pin_hash: string | null }
    | undefined;
  if (!user?.pin_hash) {
    throw new AppError(400, "PIN_REQUIRED", "Set a transaction PIN before moving money");
  }
  const ok = await verifySecret(pin, user.pin_hash);
  if (!ok) {
    audit(userId, "pin_failed", undefined);
    throw new AppError(401, "INVALID_PIN", "Incorrect transaction PIN");
  }
}

export async function setPin(userId: string, pin: string): Promise<void> {
  if (!/^\d{4}$/.test(pin)) {
    throw new AppError(400, "INVALID_PIN", "PIN must be 4 digits");
  }
  db.prepare("UPDATE users SET pin_hash = ? WHERE id = ?").run(await hashSecret(pin), userId);
}

export function findUserByLogin(login: string): UserRow | undefined {
  return db
    .prepare("SELECT * FROM users WHERE email = ? OR phone = ?")
    .get(login, login) as UserRow | undefined;
}

export function getUser(userId: string): UserRow {
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as UserRow | undefined;
  if (!user) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found");
  }
  return user;
}
