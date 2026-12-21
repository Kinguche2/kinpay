import { v4 as uuid } from "uuid";
import { db, nowIso, withTransaction } from "../db.js";
import { AppError } from "../lib/errors.js";

export type WalletRow = {
  user_id: string;
  account_number: string;
  balance_kobo: number;
  currency: string;
};

export function getWallet(userId: string): WalletRow {
  const wallet = db.prepare("SELECT * FROM wallets WHERE user_id = ?").get(userId) as WalletRow | undefined;
  if (!wallet) {
    throw new AppError(404, "WALLET_NOT_FOUND", "Wallet not found");
  }
  return wallet;
}

function postEntry(params: {
  userId: string;
  direction: "credit" | "debit";
  amountKobo: number;
  category: string;
  reference: string;
  description: string;
  counterparty?: string;
}): WalletRow {
  const wallet = getWallet(params.userId);
  const next =
    params.direction === "credit"
      ? wallet.balance_kobo + params.amountKobo
      : wallet.balance_kobo - params.amountKobo;

  if (next < 0) {
    throw new AppError(400, "INSUFFICIENT_FUNDS", "Insufficient wallet balance");
  }

  db.prepare("UPDATE wallets SET balance_kobo = ? WHERE user_id = ?").run(next, params.userId);
  db.prepare(
    `INSERT INTO ledger (id, user_id, direction, amount_kobo, balance_after, category, reference, description, counterparty, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    uuid(),
    params.userId,
    params.direction,
    params.amountKobo,
    next,
    params.category,
    params.reference,
    params.description,
    params.counterparty ?? null,
    nowIso(),
  );

  return { ...wallet, balance_kobo: next };
}

export function creditWallet(params: {
  userId: string;
  amountKobo: number;
  category: string;
  reference: string;
  description: string;
  counterparty?: string;
}): WalletRow {
  return postEntry({ ...params, direction: "credit" });
}

export function debitWallet(params: {
  userId: string;
  amountKobo: number;
  category: string;
  reference: string;
  description: string;
  counterparty?: string;
}): WalletRow {
  return postEntry({ ...params, direction: "debit" });
}

export function transferBetweenWallets(params: {
  fromUserId: string;
  toUserId: string;
  amountKobo: number;
  reference: string;
  description: string;
  fromCounterparty: string;
  toCounterparty: string;
}): void {
  if (params.fromUserId === params.toUserId) {
    throw new AppError(400, "SELF_TRANSFER", "You cannot send money to yourself");
  }
  debitWallet({
    userId: params.fromUserId,
    amountKobo: params.amountKobo,
    category: "transfer_out",
    reference: params.reference,
    description: params.description,
    counterparty: params.fromCounterparty,
  });
  creditWallet({
    userId: params.toUserId,
    amountKobo: params.amountKobo,
    category: "transfer_in",
    reference: params.reference,
    description: params.description,
    counterparty: params.toCounterparty,
  });
}

export function spentTodayKobo(userId: string): number {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(amount_kobo), 0) AS total
       FROM ledger
       WHERE user_id = ? AND direction = 'debit' AND created_at >= ?`,
    )
    .get(userId, start.toISOString()) as { total: number };
  return row.total;
}

export function assertDailyLimit(userId: string, amountKobo: number): void {
  const user = db.prepare("SELECT daily_limit_kobo FROM users WHERE id = ?").get(userId) as
    | { daily_limit_kobo: number }
    | undefined;
  if (!user) {
    throw new AppError(404, "USER_NOT_FOUND", "User not found");
  }
  if (spentTodayKobo(userId) + amountKobo > user.daily_limit_kobo) {
    throw new AppError(400, "DAILY_LIMIT", "This transaction exceeds your daily limit");
  }
}

export { withTransaction };
