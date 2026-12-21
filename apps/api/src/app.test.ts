import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.NODE_ENV = "test";
process.env.SANDBOX_MODE = "true";
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "kinpay-")), "test.db");
process.env.JWT_ACCESS_SECRET = "test-access-secret-value-32bytes!!";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-value-32bytes!";

const { buildApp } = await import("./app.js");
const { seedDemoUsers } = await import("./seed.js");

describe("KinPay API", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await seedDemoUsers();
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("logs in a seeded user on a trusted path after device verification", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { login: "ada@kinpay.demo", password: "KinPayDemo1!", deviceId: "device-ada-1" },
    });
    expect(login.statusCode).toBe(200);
    const body = login.json();
    expect(body.needsDeviceVerification).toBe(true);

    const verify = await app.inject({
      method: "POST",
      url: "/api/auth/verify-device",
      payload: { email: "ada@kinpay.demo", code: body.sandboxOtp, deviceId: "device-ada-1" },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json().user.email).toBe("ada@kinpay.demo");
  });

  it("rejects transfers with a wrong PIN", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { login: "tunde@kinpay.demo", password: "KinPayDemo1!", deviceId: "device-tunde-1" },
    });
    const challenge = login.json();
    const verify = await app.inject({
      method: "POST",
      url: "/api/auth/verify-device",
      payload: { email: "tunde@kinpay.demo", code: challenge.sandboxOtp, deviceId: "device-tunde-1" },
    });
    const token = verify.json().accessToken as string;
    const transfer = await app.inject({
      method: "POST",
      url: "/api/transfers",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        recipient: "08011111111",
        amount: 1000,
        pin: "0000",
        idempotencyKey: "idem-wrong-pin",
      },
    });
    expect(transfer.statusCode).toBe(401);
  });
});
