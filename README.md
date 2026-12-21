# KinPay

Repository: https://github.com/Kinguche2/kinpay

KinPay is a TypeScript wallet for money between people: send and receive, Circle lending, claim codes, bills, savings, schedules, and payroll.

This repository is an original implementation inspired by the public product structure of social-money apps. It is **not** affiliated with VitePays. Wallet balances in this build are sandbox funds.

## Structure

- `apps/api` — Fastify API, SQLite ledger, auth, KYC, transfers
- `apps/web` — React + Vite mobile web app, Capacitor Android wrapper

## Security

- scrypt password and PIN hashing
- short-lived access tokens and rotating refresh tokens
- httpOnly cookies plus bearer tokens for the Android shell
- new-device OTP, rate limits, Helmet headers, Zod validation
- idempotent transfers, daily limits, double-entry style ledger posts
- transaction PIN required to move money

## Local run

```bash
cp .env.example .env
npm install
npm run dev:api
npm run dev:web
```

Open http://localhost:5173

Demo user: `ada@kinpay.demo` / `KinPayDemo1!` / PIN `2580`

## Production

```bash
npm run build
npm start
```

The API serves the built web app.

## Android

```bash
npm run build --workspace=apps/web
npx cap add android --workspace=apps/web
npx cap sync android --workspace=apps/web
```

Then open the Android project and build a signed APK/AAB. Play Store publication requires a Google Play Console account.
