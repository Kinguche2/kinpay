import { config as loadEnv } from "dotenv";
import { isAbsolute, resolve } from "node:path";

const repoRoot = resolve(process.cwd(), process.cwd().endsWith("api") ? "../.." : ".");
loadEnv({ path: resolve(repoRoot, ".env") });
loadEnv();

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const isProd = process.env.NODE_ENV === "production";

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  isProd,
  port: Number(process.env.PORT ?? 8080),
  appOrigin: process.env.APP_ORIGIN ?? "http://localhost:5173",
  jwtAccessSecret: required(
    "JWT_ACCESS_SECRET",
    isProd ? undefined : "dev-access-secret-change-me-32bytes!!",
  ),
  jwtRefreshSecret: required(
    "JWT_REFRESH_SECRET",
    isProd ? undefined : "dev-refresh-secret-change-me-32bytes!",
  ),
  databasePath: (() => {
    const configured = process.env.DATABASE_PATH ?? "./data/kinpay.db";
    return isAbsolute(configured) ? configured : resolve(repoRoot, configured);
  })(),
  sandboxMode: (process.env.SANDBOX_MODE ?? "true") === "true",
  cookieSecure: (process.env.COOKIE_SECURE ?? (isProd ? "true" : "false")) === "true",
  accessTtlSeconds: 15 * 60,
  refreshTtlSeconds: 14 * 24 * 60 * 60,
};
