import { v4 as uuid } from "uuid";
import { db, nowIso } from "./db.js";
import { hashSecret, randomAccountNumber } from "./lib/crypto.js";
import { creditWallet } from "./services/ledger.js";

const DEMO_PASSWORD = "KinPayDemo1!";
const DEMO_PIN = "2580";

const people = [
  { name: "Adaeze Okafor", email: "ada@kinpay.demo", phone: "08011111111", fund: 250_000_00 },
  { name: "Tunde Bakare", email: "tunde@kinpay.demo", phone: "08022222222", fund: 80_000_00 },
  { name: "Funmi Adeyemi", email: "funmi@kinpay.demo", phone: "08033333333", fund: 120_000_00 },
  { name: "Emeka Nwosu", email: "emeka@kinpay.demo", phone: "08044444444", fund: 45_000_00 },
];

export async function seedDemoUsers(): Promise<void> {
  const existing = db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number };
  if (existing.count > 0) {
    return;
  }

  const passwordHash = await hashSecret(DEMO_PASSWORD);
  const pinHash = await hashSecret(DEMO_PIN);

  for (const person of people) {
    const id = uuid();
    db.prepare(
      `INSERT INTO users (id, full_name, email, phone, password_hash, pin_hash, email_verified, kyc_status, kyc_type, kyc_last4, trust_score, daily_limit_kobo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'verified', 'bvn', '1234', 82, 50000000, ?)`,
    ).run(id, person.name, person.email, person.phone, passwordHash, pinHash, nowIso());

    let account = randomAccountNumber();
    while (db.prepare("SELECT 1 FROM wallets WHERE account_number = ?").get(account)) {
      account = randomAccountNumber();
    }
    db.prepare(
      "INSERT INTO wallets (user_id, account_number, balance_kobo, currency) VALUES (?, ?, 0, 'NGN')",
    ).run(id, account);

    creditWallet({
      userId: id,
      amountKobo: person.fund,
      category: "sandbox_fund",
      reference: `SEED-${account}`,
      description: "Sandbox opening balance",
    });
  }
}

export const demoCredentials = {
  password: DEMO_PASSWORD,
  pin: DEMO_PIN,
  accounts: people.map((person) => ({ email: person.email, phone: person.phone, name: person.name })),
};
