const API_URL = import.meta.env.VITE_API_URL ?? "";

export type User = {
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

export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function deviceId(): string {
  const key = "kinpay.device";
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const created = crypto.randomUUID();
  localStorage.setItem(key, created);
  return created;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const token = localStorage.getItem("kinpay.access");
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);

  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  if (response.status === 401 && retry && localStorage.getItem("kinpay.refresh")) {
    const refreshed = await fetch(`${API_URL}/api/auth/refresh`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: localStorage.getItem("kinpay.refresh") }),
    });
    if (refreshed.ok) {
      const data = (await refreshed.json()) as { accessToken: string; refreshToken: string };
      localStorage.setItem("kinpay.access", data.accessToken);
      localStorage.setItem("kinpay.refresh", data.refreshToken);
      return request<T>(path, init, false);
    }
  }

  const data = (await response.json().catch(() => ({}))) as {
    error?: { code: string; message: string };
  } & T;
  if (!response.ok) {
    throw new ApiError(data.error?.code ?? "REQUEST_FAILED", data.error?.message ?? "Request failed");
  }
  return data;
}

export const api = {
  deviceId,
  demo: () => request<{ password: string; pin: string; accounts: { email: string; name: string }[] }>("/api/demo"),
  register: (body: Record<string, string>) =>
    request<{ userId: string; sandboxOtp?: string }>("/api/auth/register", { method: "POST", body: JSON.stringify(body) }),
  verify: (body: Record<string, string>) =>
    request("/api/auth/verify", { method: "POST", body: JSON.stringify({ ...body, deviceId: deviceId() }) }),
  login: (login: string, password: string) =>
    request<{
      user?: User;
      accessToken?: string;
      refreshToken?: string;
      needsVerification?: boolean;
      needsDeviceVerification?: boolean;
      email?: string;
      sandboxOtp?: string;
    }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ login, password, deviceId: deviceId() }),
    }),
  verifyDevice: (email: string, code: string) =>
    request<{ user: User; accessToken: string; refreshToken: string }>("/api/auth/verify-device", {
      method: "POST",
      body: JSON.stringify({ email, code, deviceId: deviceId() }),
    }),
  me: () => request<{ user: User }>("/api/me"),
  logout: () => request("/api/auth/logout", { method: "POST" }),
  setPin: (pin: string) => request("/api/security/pin", { method: "POST", body: JSON.stringify({ pin }) }),
  kyc: (type: "bvn" | "nin", value: string) =>
    request<{ user: User }>("/api/kyc", { method: "POST", body: JSON.stringify({ type, value }) }),
  wallet: () => request<{ wallet: { balance_kobo: number; account_number: string }; activity: LedgerItem[] }>("/api/wallet"),
  fund: (amount: number, pin: string) =>
    request("/api/wallet/fund", { method: "POST", body: JSON.stringify({ amount, pin }) }),
  lookup: (q: string) =>
    request<{ user: { fullName: string; phone: string; accountNumber: string } }>(`/api/users/lookup?q=${encodeURIComponent(q)}`),
  transfer: (body: Record<string, unknown>) =>
    request("/api/transfers", { method: "POST", body: JSON.stringify(body) }),
  circles: () => request<{ circles: Circle[] }>("/api/circles"),
  createCircle: (body: Record<string, unknown>) =>
    request("/api/circles", { method: "POST", body: JSON.stringify(body) }),
  respondCircle: (id: string, action: "approve" | "reject", pin?: string) =>
    request(`/api/circles/${id}/respond`, { method: "POST", body: JSON.stringify({ action, pin }) }),
  repayCircle: (id: string, amount: number, pin: string) =>
    request(`/api/circles/${id}/repay`, { method: "POST", body: JSON.stringify({ amount, pin }) }),
  createClaim: (amount: number, pin: string, note?: string) =>
    request<{ code: string }>("/api/claims", { method: "POST", body: JSON.stringify({ amount, pin, note }) }),
  redeemClaim: (code: string) =>
    request("/api/claims/redeem", { method: "POST", body: JSON.stringify({ code }) }),
  claims: () => request<{ claims: { id: string; amount_kobo: number; status: string; code_hint: string }[] }>("/api/claims"),
  payBill: (body: Record<string, unknown>) =>
    request<{ token?: string }>("/api/bills", { method: "POST", body: JSON.stringify(body) }),
  savings: () => request<{ goals: SavingsGoal[] }>("/api/savings"),
  createSaving: (name: string, target: number) =>
    request("/api/savings", { method: "POST", body: JSON.stringify({ name, target }) }),
  depositSaving: (id: string, amount: number, pin: string) =>
    request(`/api/savings/${id}/deposit`, { method: "POST", body: JSON.stringify({ amount, pin }) }),
  schedules: () => request<{ schedules: Schedule[] }>("/api/schedules"),
  createSchedule: (body: Record<string, unknown>) =>
    request("/api/schedules", { method: "POST", body: JSON.stringify(body) }),
  payroll: (pin: string, items: { phone: string; amount: number }[]) =>
    request("/api/payroll", { method: "POST", body: JSON.stringify({ pin, items }) }),
  notifications: () =>
    request<{ notifications: { id: string; title: string; body: string; read: number; created_at: string }[] }>(
      "/api/notifications",
    ),
  readNotifications: () => request("/api/notifications/read", { method: "POST" }),
  activity: () => request<{ activity: LedgerItem[] }>("/api/activity"),
  devices: () => request<{ devices: { id: string; label: string; last_seen: string }[] }>("/api/devices"),
};

export type LedgerItem = {
  id: string;
  direction: "credit" | "debit";
  amount_kobo: number;
  description: string;
  counterparty: string | null;
  created_at: string;
  category: string;
};

export type Circle = {
  id: string;
  requester_id: string;
  counterparty_id: string;
  requester_name: string;
  counterparty_name: string;
  kind: "lend" | "borrow";
  amount_kobo: number;
  repaid_kobo: number;
  reason: string;
  due_date: string | null;
  status: string;
};

export type SavingsGoal = {
  id: string;
  name: string;
  target_kobo: number;
  saved_kobo: number;
};

export type Schedule = {
  id: string;
  recipient_phone: string;
  amount_kobo: number;
  cadence: string;
  next_run: string;
  status: string;
};

export function naira(kobo: number): string {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN" }).format(kobo / 100);
}
