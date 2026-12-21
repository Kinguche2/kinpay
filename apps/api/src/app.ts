import { existsSync } from "node:fs";
import { resolve } from "node:path";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { v4 as uuid } from "uuid";
import { z } from "zod";
import { env } from "./config.js";
import { db, nowIso, withTransaction } from "./db.js";
import {
  hashSecret,
  normalizeEmail,
  normalizePhone,
  randomAccountNumber,
  randomClaimCode,
  sha256,
  verifySecret,
} from "./lib/crypto.js";
import { AppError } from "./lib/errors.js";
import { nairaToKobo } from "./lib/money.js";
import { audit, notify } from "./lib/notify.js";
import { demoCredentials } from "./seed.js";
import {
  consumeOtp,
  createOtp,
  createSession,
  findUserByLogin,
  getUser,
  requirePin,
  revokeSession,
  rotateRefreshToken,
  setPin,
  toPublicUser,
  verifyAccessToken,
} from "./services/auth.js";
import {
  assertDailyLimit,
  creditWallet,
  debitWallet,
  getWallet,
  transferBetweenWallets,
} from "./services/ledger.js";

type AuthedRequest = FastifyRequest & { userId: string; sessionId: string };

const pinSchema = z.string().regex(/^\d{4}$/);
const amountSchema = z.number().positive().max(5_000_000);

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new AppError(400, "VALIDATION_ERROR", result.error.issues[0]?.message ?? "Invalid request");
  }
  return result.data;
}

function cookieOpts() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: env.cookieSecure,
    path: "/",
  };
}

async function authenticate(request: FastifyRequest): Promise<void> {
  const header = request.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const token = bearer ?? request.cookies.kp_access;
  if (!token) {
    throw new AppError(401, "UNAUTHENTICATED", "Please sign in");
  }
  const payload = await verifyAccessToken(token);
  (request as AuthedRequest).userId = payload.userId;
  (request as AuthedRequest).sessionId = payload.sessionId;
}

function findUserByPhoneOrAccount(value: string) {
  const phone = normalizePhone(value);
  return db
    .prepare(
      `SELECT u.id, u.full_name, u.phone, w.account_number
       FROM users u JOIN wallets w ON w.user_id = u.id
       WHERE u.phone = ? OR w.account_number = ?`,
    )
    .get(phone, value) as { id: string; full_name: string; phone: string; account_number: string } | undefined;
}

function uniqueAccountNumber(): string {
  let account = randomAccountNumber();
  while (db.prepare("SELECT 1 FROM wallets WHERE account_number = ?").get(account)) {
    account = randomAccountNumber();
  }
  return account;
}

export async function buildApp() {
  const app = Fastify({
    logger: env.nodeEnv !== "test",
    trustProxy: true,
  });

  await app.register(helmet, {
    contentSecurityPolicy: env.isProd
      ? {
          directives: {
            defaultSrc: ["'self'"],
            imgSrc: ["'self'", "data:"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com"],
            scriptSrc: ["'self'"],
            connectSrc: ["'self'"],
          },
        }
      : false,
  });
  await app.register(cors, {
    origin: [env.appOrigin, "https://localhost", "capacitor://localhost", "http://localhost"],
    credentials: true,
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 300,
    timeWindow: "1 minute",
    allowList: (request) => !request.url.startsWith("/api/"),
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({ error: { code: error.code, message: error.message } });
    }
    const statusCode = typeof error === "object" && error && "statusCode" in error ? Number(error.statusCode) : 500;
    if (statusCode === 429) {
      return reply.status(429).send({ error: { code: "RATE_LIMIT", message: "Too many requests. Try again shortly." } });
    }
    request.log.error(error);
    return reply.status(500).send({ error: { code: "INTERNAL", message: "Something went wrong" } });
  });

  app.get("/api/health", async () => ({ ok: true, sandbox: env.sandboxMode }));

  app.get("/api/demo", async () => {
    if (!env.sandboxMode) {
      throw new AppError(404, "NOT_FOUND", "Not found");
    }
    return demoCredentials;
  });

  app.post("/api/auth/register", { config: { rateLimit: { max: 10, timeWindow: "10 minutes" } } }, async (request) => {
    const body = parse(
      z.object({
        fullName: z.string().trim().min(2).max(80),
        email: z.string().email(),
        phone: z.string().min(10).max(16),
        password: z.string().min(10).max(72),
        dateOfBirth: z.string().optional(),
      }),
      request.body,
    );
    const email = normalizeEmail(body.email);
    const phone = normalizePhone(body.phone);
    if (!/^0\d{10}$/.test(phone)) {
      throw new AppError(400, "INVALID_PHONE", "Enter a valid Nigerian phone number");
    }
    if (db.prepare("SELECT 1 FROM users WHERE email = ? OR phone = ?").get(email, phone)) {
      throw new AppError(409, "ACCOUNT_EXISTS", "An account with that email or phone already exists");
    }

    const id = uuid();
    db.prepare(
      `INSERT INTO users (id, full_name, email, phone, password_hash, date_of_birth, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, body.fullName, email, phone, await hashSecret(body.password), body.dateOfBirth ?? null, nowIso());
    db.prepare("INSERT INTO wallets (user_id, account_number, balance_kobo) VALUES (?, ?, 0)").run(
      id,
      uniqueAccountNumber(),
    );

    const otp = await createOtp({ userId: id, destination: email, purpose: "verify_email" });
    audit(id, "register", request.ip);
    return {
      userId: id,
      needsVerification: true,
      sandboxOtp: env.sandboxMode ? otp : undefined,
    };
  });

  app.post("/api/auth/verify", async (request) => {
    const body = parse(
      z.object({
        email: z.string().email(),
        code: z.string().length(6),
        deviceId: z.string().min(8).max(80),
      }),
      request.body,
    );
    const email = normalizeEmail(body.email);
    consumeOtp(email, "verify_email", body.code);
    const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined;
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }
    db.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").run(user.id);
    db.prepare(
      `INSERT INTO devices (id, user_id, device_id, label, trusted, last_seen)
       VALUES (?, ?, ?, 'Primary device', 1, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET trusted = 1, last_seen = excluded.last_seen`,
    ).run(uuid(), user.id, body.deviceId, nowIso());
    return { verified: true };
  });

  app.post("/api/auth/login", { config: { rateLimit: { max: 8, timeWindow: "10 minutes" } } }, async (request, reply) => {
    const body = parse(
      z.object({
        login: z.string().min(3),
        password: z.string().min(1),
        deviceId: z.string().min(8).max(80),
      }),
      request.body,
    );
    const login = body.login.includes("@") ? normalizeEmail(body.login) : normalizePhone(body.login);
    const user = findUserByLogin(login);
    if (!user || !(await verifySecret(body.password, user.password_hash))) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Incorrect login details");
    }
    if (!user.email_verified) {
      const otp = await createOtp({ userId: user.id, destination: user.email, purpose: "verify_email" });
      return { needsVerification: true, email: user.email, sandboxOtp: env.sandboxMode ? otp : undefined };
    }

    const device = db
      .prepare("SELECT trusted FROM devices WHERE user_id = ? AND device_id = ?")
      .get(user.id, body.deviceId) as { trusted: number } | undefined;

    if (!device?.trusted) {
      const otp = await createOtp({ userId: user.id, destination: user.email, purpose: "new_device" });
      audit(user.id, "new_device_challenge", request.ip, { deviceId: body.deviceId });
      return {
        needsDeviceVerification: true,
        email: user.email,
        sandboxOtp: env.sandboxMode ? otp : undefined,
      };
    }

    db.prepare("UPDATE devices SET last_seen = ? WHERE user_id = ? AND device_id = ?").run(
      nowIso(),
      user.id,
      body.deviceId,
    );
    const session = await createSession(user.id, body.deviceId);
    reply.setCookie("kp_access", session.accessToken, { ...cookieOpts(), maxAge: env.accessTtlSeconds });
    reply.setCookie("kp_refresh", session.refreshToken, { ...cookieOpts(), maxAge: env.refreshTtlSeconds });
    audit(user.id, "login", request.ip);
    return { user: toPublicUser(user.id), accessToken: session.accessToken, refreshToken: session.refreshToken };
  });

  app.post("/api/auth/verify-device", async (request, reply) => {
    const body = parse(
      z.object({
        email: z.string().email(),
        code: z.string().length(6),
        deviceId: z.string().min(8).max(80),
      }),
      request.body,
    );
    const email = normalizeEmail(body.email);
    consumeOtp(email, "new_device", body.code);
    const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined;
    if (!user) {
      throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }
    db.prepare(
      `INSERT INTO devices (id, user_id, device_id, label, trusted, last_seen)
       VALUES (?, ?, ?, 'Verified device', 1, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET trusted = 1, last_seen = excluded.last_seen`,
    ).run(uuid(), user.id, body.deviceId, nowIso());
    const session = await createSession(user.id, body.deviceId);
    reply.setCookie("kp_access", session.accessToken, { ...cookieOpts(), maxAge: env.accessTtlSeconds });
    reply.setCookie("kp_refresh", session.refreshToken, { ...cookieOpts(), maxAge: env.refreshTtlSeconds });
    notify(user.id, "New device verified", "A new device was trusted on your KinPay account.");
    return { user: toPublicUser(user.id), accessToken: session.accessToken, refreshToken: session.refreshToken };
  });

  app.post("/api/auth/refresh", async (request, reply) => {
    const body = (request.body ?? {}) as { refreshToken?: string };
    const refreshToken = body.refreshToken ?? request.cookies.kp_refresh;
    if (!refreshToken) {
      throw new AppError(401, "UNAUTHENTICATED", "Please sign in again");
    }
    const rotated = await rotateRefreshToken(refreshToken);
    reply.setCookie("kp_access", rotated.accessToken, { ...cookieOpts(), maxAge: env.accessTtlSeconds });
    reply.setCookie("kp_refresh", rotated.refreshToken, { ...cookieOpts(), maxAge: env.refreshTtlSeconds });
    return {
      user: toPublicUser(rotated.userId),
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
    };
  });

  app.post("/api/auth/logout", { preHandler: authenticate }, async (request, reply) => {
    revokeSession((request as AuthedRequest).sessionId);
    reply.clearCookie("kp_access", cookieOpts());
    reply.clearCookie("kp_refresh", cookieOpts());
    return { ok: true };
  });

  app.get("/api/me", { preHandler: authenticate }, async (request) => {
    return { user: toPublicUser((request as AuthedRequest).userId) };
  });

  app.post("/api/security/pin", { preHandler: authenticate }, async (request) => {
    const body = parse(z.object({ pin: pinSchema }), request.body);
    await setPin((request as AuthedRequest).userId, body.pin);
    return { ok: true };
  });

  app.post("/api/kyc", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(
      z.object({
        type: z.enum(["bvn", "nin"]),
        value: z.string().regex(/^\d{11}$/),
      }),
      request.body,
    );
    db.prepare(
      `UPDATE users SET kyc_status = 'verified', kyc_type = ?, kyc_last4 = ?, daily_limit_kobo = 50000000 WHERE id = ?`,
    ).run(body.type, body.value.slice(-4), userId);
    notify(userId, "Identity verified", "Your KYC is complete. Higher limits are now active.");
    audit(userId, "kyc_verified", request.ip, { type: body.type });
    return { user: toPublicUser(userId) };
  });

  app.get("/api/wallet", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const wallet = getWallet(userId);
    const activity = db
      .prepare("SELECT * FROM ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 30")
      .all(userId);
    return { wallet, activity };
  });

  app.post("/api/wallet/fund", { preHandler: authenticate }, async (request) => {
    if (!env.sandboxMode) {
      throw new AppError(403, "SANDBOX_ONLY", "Live funding is not enabled");
    }
    const userId = (request as AuthedRequest).userId;
    const body = parse(z.object({ amount: amountSchema, pin: pinSchema }), request.body);
    await requirePin(userId, body.pin);
    const amountKobo = nairaToKobo(body.amount);
    const reference = `FUND-${uuid().slice(0, 8).toUpperCase()}`;
    const wallet = creditWallet({
      userId,
      amountKobo,
      category: "sandbox_fund",
      reference,
      description: "Sandbox bank transfer funding",
    });
    notify(userId, "Wallet funded", `₦${body.amount.toLocaleString()} was added to your wallet.`);
    return { wallet, reference };
  });

  app.get("/api/users/lookup", { preHandler: authenticate }, async (request) => {
    const query = parse(z.object({ q: z.string().min(3) }), request.query);
    const match = findUserByPhoneOrAccount(query.q);
    if (!match) {
      throw new AppError(404, "USER_NOT_FOUND", "No KinPay user matches that phone or account");
    }
    return { user: { id: match.id, fullName: match.full_name, phone: match.phone, accountNumber: match.account_number } };
  });

  app.post("/api/transfers", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(
      z.object({
        recipient: z.string().min(3),
        amount: amountSchema,
        note: z.string().max(120).optional(),
        pin: pinSchema,
        idempotencyKey: z.string().min(8).max(80),
      }),
      request.body,
    );
    await requirePin(userId, body.pin);
    const existing = db.prepare("SELECT * FROM transfers WHERE idempotency_key = ?").get(body.idempotencyKey);
    if (existing) {
      return { transfer: existing, replayed: true };
    }
    const recipient = findUserByPhoneOrAccount(body.recipient);
    if (!recipient) {
      throw new AppError(404, "USER_NOT_FOUND", "Recipient not found");
    }
    const amountKobo = nairaToKobo(body.amount);
    assertDailyLimit(userId, amountKobo);
    const sender = getUser(userId);
    const reference = `TRF-${uuid().slice(0, 8).toUpperCase()}`;
    const transferId = uuid();

    withTransaction(() => {
      transferBetweenWallets({
        fromUserId: userId,
        toUserId: recipient.id,
        amountKobo,
        reference,
        description: body.note?.trim() || "KinPay transfer",
        fromCounterparty: recipient.full_name,
        toCounterparty: sender.full_name,
      });
      db.prepare(
        `INSERT INTO transfers (id, idempotency_key, from_user_id, to_user_id, amount_kobo, note, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'completed', ?)`,
      ).run(transferId, body.idempotencyKey, userId, recipient.id, amountKobo, body.note ?? null, nowIso());
    });

    notify(userId, "Transfer sent", `You sent ₦${body.amount.toLocaleString()} to ${recipient.full_name}.`);
    notify(recipient.id, "Money received", `${sender.full_name} sent you ₦${body.amount.toLocaleString()}.`);
    audit(userId, "transfer", request.ip, { reference, amountKobo });
    return { transfer: { id: transferId, reference, status: "completed" } };
  });

  app.get("/api/circles", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const rows = db
      .prepare(
        `SELECT c.*, 
                ru.full_name AS requester_name, cu.full_name AS counterparty_name
         FROM circles c
         JOIN users ru ON ru.id = c.requester_id
         JOIN users cu ON cu.id = c.counterparty_id
         WHERE c.requester_id = ? OR c.counterparty_id = ?
         ORDER BY c.created_at DESC`,
      )
      .all(userId, userId);
    return { circles: rows };
  });

  app.post("/api/circles", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(
      z.object({
        counterparty: z.string().min(3),
        kind: z.enum(["lend", "borrow"]),
        amount: amountSchema,
        reason: z.string().trim().min(3).max(120),
        dueDate: z.string().optional(),
        pin: pinSchema.optional(),
      }),
      request.body,
    );
    const other = findUserByPhoneOrAccount(body.counterparty);
    if (!other) {
      throw new AppError(404, "USER_NOT_FOUND", "Circle member not found");
    }
    if (other.id === userId) {
      throw new AppError(400, "INVALID_COUNTERPARTY", "Choose someone else");
    }

    const amountKobo = nairaToKobo(body.amount);
    const id = uuid();
    const me = getUser(userId);

    if (body.kind === "lend") {
      if (!body.pin) {
        throw new AppError(400, "PIN_REQUIRED", "PIN is required to lend money");
      }
      await requirePin(userId, body.pin);
      assertDailyLimit(userId, amountKobo);
      const reference = `CIR-${id.slice(0, 8).toUpperCase()}`;
      withTransaction(() => {
        transferBetweenWallets({
          fromUserId: userId,
          toUserId: other.id,
          amountKobo,
          reference,
          description: `Circle lend: ${body.reason}`,
          fromCounterparty: other.full_name,
          toCounterparty: me.full_name,
        });
        db.prepare(
          `INSERT INTO circles (id, requester_id, counterparty_id, kind, amount_kobo, repaid_kobo, reason, due_date, status, created_at)
           VALUES (?, ?, ?, 'lend', ?, 0, ?, ?, 'active', ?)`,
        ).run(id, userId, other.id, amountKobo, body.reason, body.dueDate ?? null, nowIso());
      });
      notify(other.id, "Circle loan received", `${me.full_name} lent you ₦${body.amount.toLocaleString()} for ${body.reason}.`);
    } else {
      db.prepare(
        `INSERT INTO circles (id, requester_id, counterparty_id, kind, amount_kobo, repaid_kobo, reason, due_date, status, created_at)
         VALUES (?, ?, ?, 'borrow', ?, 0, ?, ?, 'pending', ?)`,
      ).run(id, userId, other.id, amountKobo, body.reason, body.dueDate ?? null, nowIso());
      notify(other.id, "Circle request", `${me.full_name} asked to borrow ₦${body.amount.toLocaleString()} for ${body.reason}.`);
    }

    return { id };
  });

  app.post("/api/circles/:id/respond", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const { id } = request.params as { id: string };
    const body = parse(z.object({ action: z.enum(["approve", "reject"]), pin: pinSchema.optional() }), request.body);
    const circle = db.prepare("SELECT * FROM circles WHERE id = ?").get(id) as
      | {
          id: string;
          requester_id: string;
          counterparty_id: string;
          kind: string;
          amount_kobo: number;
          reason: string;
          status: string;
        }
      | undefined;
    if (!circle || circle.counterparty_id !== userId || circle.status !== "pending") {
      throw new AppError(404, "NOT_FOUND", "Pending Circle request not found");
    }
    if (body.action === "reject") {
      db.prepare("UPDATE circles SET status = 'rejected' WHERE id = ?").run(id);
      notify(circle.requester_id, "Circle request declined", "Your Circle request was declined.");
      return { status: "rejected" };
    }
    if (!body.pin) {
      throw new AppError(400, "PIN_REQUIRED", "PIN is required to approve a loan");
    }
    await requirePin(userId, body.pin);
    assertDailyLimit(userId, circle.amount_kobo);
    const lender = getUser(userId);
    const borrower = getUser(circle.requester_id);
    withTransaction(() => {
      transferBetweenWallets({
        fromUserId: userId,
        toUserId: circle.requester_id,
        amountKobo: circle.amount_kobo,
        reference: `CIR-${id.slice(0, 8).toUpperCase()}`,
        description: `Circle lend: ${circle.reason}`,
        fromCounterparty: borrower.full_name,
        toCounterparty: lender.full_name,
      });
      db.prepare("UPDATE circles SET status = 'active' WHERE id = ?").run(id);
    });
    notify(circle.requester_id, "Circle request approved", `${lender.full_name} approved your Circle request.`);
    return { status: "active" };
  });

  app.post("/api/circles/:id/repay", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const { id } = request.params as { id: string };
    const body = parse(z.object({ amount: amountSchema, pin: pinSchema }), request.body);
    await requirePin(userId, body.pin);
    const circle = db.prepare("SELECT * FROM circles WHERE id = ?").get(id) as
      | {
          id: string;
          requester_id: string;
          counterparty_id: string;
          kind: string;
          amount_kobo: number;
          repaid_kobo: number;
          reason: string;
          status: string;
        }
      | undefined;
    if (!circle || circle.status !== "active") {
      throw new AppError(404, "NOT_FOUND", "Active Circle not found");
    }
    const borrowerId = circle.kind === "lend" ? circle.counterparty_id : circle.requester_id;
    const lenderId = circle.kind === "lend" ? circle.requester_id : circle.counterparty_id;
    if (userId !== borrowerId) {
      throw new AppError(403, "FORBIDDEN", "Only the borrower can repay this Circle");
    }
    const remaining = circle.amount_kobo - circle.repaid_kobo;
    const amountKobo = nairaToKobo(body.amount);
    if (amountKobo > remaining) {
      throw new AppError(400, "OVERPAY", "Amount is more than the remaining balance");
    }
    const borrower = getUser(borrowerId);
    const lender = getUser(lenderId);
    withTransaction(() => {
      transferBetweenWallets({
        fromUserId: borrowerId,
        toUserId: lenderId,
        amountKobo,
        reference: `CRP-${id.slice(0, 8).toUpperCase()}`,
        description: `Circle repayment: ${circle.reason}`,
        fromCounterparty: lender.full_name,
        toCounterparty: borrower.full_name,
      });
      const repaid = circle.repaid_kobo + amountKobo;
      db.prepare("UPDATE circles SET repaid_kobo = ?, status = ? WHERE id = ?").run(
        repaid,
        repaid >= circle.amount_kobo ? "settled" : "active",
        id,
      );
    });
    notify(lenderId, "Circle repayment", `${borrower.full_name} repaid ₦${body.amount.toLocaleString()}.`);
    return { ok: true };
  });

  app.post("/api/claims", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(
      z.object({ amount: amountSchema, note: z.string().max(120).optional(), pin: pinSchema }),
      request.body,
    );
    await requirePin(userId, body.pin);
    const amountKobo = nairaToKobo(body.amount);
    assertDailyLimit(userId, amountKobo);
    const code = randomClaimCode();
    const id = uuid();
    withTransaction(() => {
      debitWallet({
        userId,
        amountKobo,
        category: "claim_hold",
        reference: `CLM-${id.slice(0, 8).toUpperCase()}`,
        description: "Claim money reserved",
      });
      db.prepare(
        `INSERT INTO claims (id, sender_id, code_hash, code_hint, amount_kobo, note, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      ).run(
        id,
        userId,
        sha256(code),
        code.slice(-2),
        amountKobo,
        body.note ?? null,
        new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
        nowIso(),
      );
    });
    return { id, code, expiresInHours: 72 };
  });

  app.post("/api/claims/redeem", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(z.object({ code: z.string().trim().min(6).max(12) }), request.body);
    const claim = db.prepare("SELECT * FROM claims WHERE code_hash = ?").get(sha256(body.code.toUpperCase())) as
      | {
          id: string;
          sender_id: string;
          amount_kobo: number;
          status: string;
          expires_at: string;
        }
      | undefined;
    if (!claim || claim.status !== "open") {
      throw new AppError(404, "CLAIM_NOT_FOUND", "Claim code is invalid or already used");
    }
    if (claim.expires_at < nowIso()) {
      throw new AppError(400, "CLAIM_EXPIRED", "This claim code has expired");
    }
    if (claim.sender_id === userId) {
      throw new AppError(400, "SELF_CLAIM", "You cannot redeem your own claim");
    }
    const sender = getUser(claim.sender_id);
    withTransaction(() => {
      creditWallet({
        userId,
        amountKobo: claim.amount_kobo,
        category: "claim_in",
        reference: `CLM-${claim.id.slice(0, 8).toUpperCase()}`,
        description: "Claim money redeemed",
        counterparty: sender.full_name,
      });
      db.prepare("UPDATE claims SET status = 'redeemed', redeemed_by = ? WHERE id = ?").run(userId, claim.id);
    });
    notify(claim.sender_id, "Claim redeemed", "Your claim code was redeemed.");
    return { amountKobo: claim.amount_kobo };
  });

  app.get("/api/claims", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const claims = db
      .prepare(
        "SELECT id, code_hint, amount_kobo, note, status, expires_at, created_at FROM claims WHERE sender_id = ? ORDER BY created_at DESC",
      )
      .all(userId);
    return { claims };
  });

  app.post("/api/bills", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(
      z.object({
        category: z.enum(["airtime", "data", "electricity", "cable"]),
        provider: z.string().min(2).max(40),
        customerRef: z.string().min(5).max(30),
        amount: amountSchema,
        pin: pinSchema,
      }),
      request.body,
    );
    await requirePin(userId, body.pin);
    const amountKobo = nairaToKobo(body.amount);
    assertDailyLimit(userId, amountKobo);
    const id = uuid();
    const token =
      body.category === "electricity"
        ? `${Math.floor(1000 + Math.random() * 9000)}-${Math.floor(1000 + Math.random() * 9000)}-${Math.floor(1000 + Math.random() * 9000)}`
        : null;
    withTransaction(() => {
      debitWallet({
        userId,
        amountKobo,
        category: "bill",
        reference: `BIL-${id.slice(0, 8).toUpperCase()}`,
        description: `${body.provider} ${body.category}`,
        counterparty: body.customerRef,
      });
      db.prepare(
        `INSERT INTO bills (id, user_id, category, provider, customer_ref, amount_kobo, token, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?)`,
      ).run(id, userId, body.category, body.provider, body.customerRef, amountKobo, token, nowIso());
    });
    notify(userId, "Bill paid", `${body.provider} payment completed.`);
    return { id, token, status: "completed" };
  });

  app.get("/api/bills", { preHandler: authenticate }, async (request) => {
    const bills = db
      .prepare("SELECT * FROM bills WHERE user_id = ? ORDER BY created_at DESC LIMIT 30")
      .all((request as AuthedRequest).userId);
    return { bills };
  });

  app.post("/api/savings", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(z.object({ name: z.string().min(2).max(40), target: amountSchema }), request.body);
    const id = uuid();
    db.prepare("INSERT INTO savings (id, user_id, name, target_kobo, saved_kobo, created_at) VALUES (?, ?, ?, ?, 0, ?)").run(
      id,
      userId,
      body.name,
      nairaToKobo(body.target),
      nowIso(),
    );
    return { id };
  });

  app.post("/api/savings/:id/deposit", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const { id } = request.params as { id: string };
    const body = parse(z.object({ amount: amountSchema, pin: pinSchema }), request.body);
    await requirePin(userId, body.pin);
    const goal = db.prepare("SELECT * FROM savings WHERE id = ? AND user_id = ?").get(id, userId) as
      | { id: string; saved_kobo: number; name: string }
      | undefined;
    if (!goal) {
      throw new AppError(404, "NOT_FOUND", "Savings goal not found");
    }
    const amountKobo = nairaToKobo(body.amount);
    withTransaction(() => {
      debitWallet({
        userId,
        amountKobo,
        category: "savings",
        reference: `SAV-${id.slice(0, 8).toUpperCase()}`,
        description: `Saved to ${goal.name}`,
      });
      db.prepare("UPDATE savings SET saved_kobo = saved_kobo + ? WHERE id = ?").run(amountKobo, id);
    });
    return { ok: true };
  });

  app.get("/api/savings", { preHandler: authenticate }, async (request) => {
    const goals = db.prepare("SELECT * FROM savings WHERE user_id = ? ORDER BY created_at DESC").all(
      (request as AuthedRequest).userId,
    );
    return { goals };
  });

  app.post("/api/schedules", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(
      z.object({
        recipient: z.string().min(10),
        amount: amountSchema,
        note: z.string().max(120).optional(),
        cadence: z.enum(["once", "weekly", "monthly"]),
        nextRun: z.string(),
        pin: pinSchema,
      }),
      request.body,
    );
    await requirePin(userId, body.pin);
    const id = uuid();
    db.prepare(
      `INSERT INTO schedules (id, user_id, recipient_phone, amount_kobo, note, cadence, next_run, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
    ).run(
      id,
      userId,
      normalizePhone(body.recipient),
      nairaToKobo(body.amount),
      body.note ?? null,
      body.cadence,
      body.nextRun,
      nowIso(),
    );
    return { id };
  });

  app.get("/api/schedules", { preHandler: authenticate }, async (request) => {
    const schedules = db
      .prepare("SELECT * FROM schedules WHERE user_id = ? ORDER BY next_run ASC")
      .all((request as AuthedRequest).userId);
    return { schedules };
  });

  app.post("/api/payroll", { preHandler: authenticate }, async (request) => {
    const userId = (request as AuthedRequest).userId;
    const body = parse(
      z.object({
        pin: pinSchema,
        items: z
          .array(z.object({ phone: z.string().min(10), amount: amountSchema }))
          .min(1)
          .max(50),
      }),
      request.body,
    );
    await requirePin(userId, body.pin);
    const parsed = body.items.map((item) => ({
      phone: normalizePhone(item.phone),
      amountKobo: nairaToKobo(item.amount),
    }));
    const total = parsed.reduce((sum, item) => sum + item.amountKobo, 0);
    assertDailyLimit(userId, total);
    const payrollId = uuid();
    const sender = getUser(userId);

    withTransaction(() => {
      db.prepare("INSERT INTO payrolls (id, user_id, status, total_kobo, created_at) VALUES (?, ?, 'processing', ?, ?)").run(
        payrollId,
        userId,
        total,
        nowIso(),
      );
      for (const item of parsed) {
        const recipient = findUserByPhoneOrAccount(item.phone);
        const itemId = uuid();
        if (!recipient) {
          db.prepare(
            "INSERT INTO payroll_items (id, payroll_id, phone, amount_kobo, status, error) VALUES (?, ?, ?, ?, 'failed', ?)",
          ).run(itemId, payrollId, item.phone, item.amountKobo, "Recipient not found");
          continue;
        }
        transferBetweenWallets({
          fromUserId: userId,
          toUserId: recipient.id,
          amountKobo: item.amountKobo,
          reference: `PAY-${payrollId.slice(0, 8).toUpperCase()}`,
          description: "Payroll payment",
          fromCounterparty: recipient.full_name,
          toCounterparty: sender.full_name,
        });
        db.prepare(
          "INSERT INTO payroll_items (id, payroll_id, phone, amount_kobo, status) VALUES (?, ?, ?, ?, 'completed')",
        ).run(itemId, payrollId, item.phone, item.amountKobo);
        notify(recipient.id, "Payroll received", `${sender.full_name} paid you ₦${(item.amountKobo / 100).toLocaleString()}.`);
      }
      db.prepare("UPDATE payrolls SET status = 'completed' WHERE id = ?").run(payrollId);
    });

    return { id: payrollId, totalKobo: total };
  });

  app.get("/api/notifications", { preHandler: authenticate }, async (request) => {
    const notifications = db
      .prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50")
      .all((request as AuthedRequest).userId);
    return { notifications };
  });

  app.post("/api/notifications/read", { preHandler: authenticate }, async (request) => {
    db.prepare("UPDATE notifications SET read = 1 WHERE user_id = ?").run((request as AuthedRequest).userId);
    return { ok: true };
  });

  app.get("/api/devices", { preHandler: authenticate }, async (request) => {
    const devices = db
      .prepare("SELECT id, device_id, label, trusted, last_seen FROM devices WHERE user_id = ?")
      .all((request as AuthedRequest).userId);
    return { devices };
  });

  app.get("/api/activity", { preHandler: authenticate }, async (request) => {
    const activity = db
      .prepare("SELECT * FROM ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 100")
      .all((request as AuthedRequest).userId);
    return { activity };
  });

  const webDist = resolve(process.cwd(), "../web/dist");
  const altDist = resolve(process.cwd(), "apps/web/dist");
  const staticRoot = existsSync(webDist) ? webDist : existsSync(altDist) ? altDist : null;
  if (staticRoot) {
    await app.register(fastifyStatic, { root: staticRoot });
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) {
        return reply.status(404).send({ error: { code: "NOT_FOUND", message: "Not found" } });
      }
      return reply.sendFile("index.html");
    });
  }

  return app;
}
