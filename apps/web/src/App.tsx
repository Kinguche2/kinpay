import { FormEvent, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, Navigate, NavLink, Route, Routes, useNavigate } from "react-router-dom";
import { api, naira, type Circle, type LedgerItem, type SavingsGoal, type Schedule } from "./api";
import { useAuth } from "./auth";

function Phone({ children, landing = false }: { children: ReactNode; landing?: boolean }) {
  return (
    <div className={`shell ${landing ? "landing" : ""}`}>
      <div className="phone">{children}</div>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function LandingPage() {
  return (
    <Phone landing>
      <div className="hero">
        <div className="brand">KinPay</div>
        <p className="lede" style={{ color: "#d5e4db" }}>
          Your money. Your people. Send, share, lend, and keep every naira on record.
        </p>
        <div className="card feature">
          <strong>Circle</strong>
          <p>Request, lend, agree a repayment date, and see who still owes what.</p>
        </div>
        <div className="card feature">
          <strong>Claim money</strong>
          <p>Share a code when someone would rather not send bank details.</p>
        </div>
        <div className="card feature">
          <strong>Everyday payments</strong>
          <p>Wallet transfers, bills, savings, schedules, and payroll in one place.</p>
        </div>
        <Link className="btn secondary" to="/signup" style={{ display: "block", textAlign: "center", textDecoration: "none" }}>
          Create account
        </Link>
        <div style={{ height: 10 }} />
        <Link className="btn ghost" to="/login" style={{ display: "block", textAlign: "center", textDecoration: "none", color: "white", borderColor: "rgba(255,255,255,0.2)" }}>
          Sign in
        </Link>
        <p className="muted" style={{ marginTop: 18 }}>
          <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link> · <Link to="/download">Android</Link>
        </p>
      </div>
    </Phone>
  );
}

function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [otp, setOtp] = useState("");
  const [sandboxOtp, setSandboxOtp] = useState("");
  const [pendingEmail, setPendingEmail] = useState("");
  const [step, setStep] = useState<"form" | "verify" | "device">("form");
  const [demo, setDemo] = useState<{ password: string; pin: string; accounts: { email: string; name: string }[] } | null>(null);

  useEffect(() => {
    api.demo().then(setDemo).catch(() => undefined);
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      if (mode === "signup") {
        const result = await api.register({
          fullName: String(form.get("fullName")),
          email: String(form.get("email")),
          phone: String(form.get("phone")),
          password: String(form.get("password")),
        });
        setPendingEmail(String(form.get("email")));
        setSandboxOtp(result.sandboxOtp ?? "");
        setStep("verify");
        return;
      }
      const result = await api.login(String(form.get("login")), String(form.get("password")));
      if (result.needsVerification || result.needsDeviceVerification) {
        setPendingEmail(result.email ?? "");
        setSandboxOtp(result.sandboxOtp ?? "");
        setStep(result.needsVerification ? "verify" : "device");
        return;
      }
      if (result.user && result.accessToken && result.refreshToken) {
        setSession(result.user, result.accessToken, result.refreshToken);
        navigate("/app");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to continue");
    }
  }

  async function onVerify(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      if (step === "verify") {
        await api.verify({ email: pendingEmail, code: otp });
        navigate("/login");
        return;
      }
      const result = await api.verifyDevice(pendingEmail, otp);
      setSession(result.user, result.accessToken, result.refreshToken);
      navigate("/app");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed");
    }
  }

  return (
    <Phone>
      <div className="page">
        <div className="brand">KinPay</div>
        <h1>{mode === "login" ? "Welcome back" : "Create your account"}</h1>
        {demo && (
          <div className="sandbox">
            Sandbox demo: {demo.accounts[0]?.email} / {demo.password}. PIN {demo.pin}.
          </div>
        )}
        {step === "form" ? (
          <form onSubmit={onSubmit}>
            {mode === "signup" && (
              <>
                <Field label="Full name"><input name="fullName" required /></Field>
                <Field label="Email"><input name="email" type="email" required /></Field>
                <Field label="Phone"><input name="phone" placeholder="08012345678" required /></Field>
              </>
            )}
            {mode === "login" && <Field label="Email or phone"><input name="login" required /></Field>}
            <Field label="Password"><input name="password" type="password" required minLength={10} /></Field>
            {error && <p className="error">{error}</p>}
            <button className="btn" type="submit">{mode === "login" ? "Sign in" : "Continue"}</button>
          </form>
        ) : (
          <form onSubmit={onVerify}>
            <p className="lede">Enter the 6-digit code sent for {pendingEmail}.</p>
            {sandboxOtp && <div className="sandbox">Sandbox code: {sandboxOtp}</div>}
            <Field label="Verification code"><input value={otp} onChange={(e) => setOtp(e.target.value)} required /></Field>
            {error && <p className="error">{error}</p>}
            <button className="btn" type="submit">Verify</button>
          </form>
        )}
        <p className="muted">
          {mode === "login" ? <Link to="/signup">Need an account?</Link> : <Link to="/login">Already registered?</Link>}
        </p>
      </div>
    </Phone>
  );
}

function Guard({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return <Phone><div className="page">Loading…</div></Phone>;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function AppShell({ children }: { children: ReactNode }) {
  return (
    <Phone>
      {children}
      <nav className="nav">
        <NavLink to="/app" end>Home</NavLink>
        <NavLink to="/app/circle">Circle</NavLink>
        <NavLink to="/app/pay">Pay</NavLink>
        <NavLink to="/app/activity">Activity</NavLink>
        <NavLink to="/app/me">Me</NavLink>
      </nav>
    </Phone>
  );
}

function HomePage() {
  const { user } = useAuth();
  const [activity, setActivity] = useState<LedgerItem[]>([]);
  const [circles, setCircles] = useState<Circle[]>([]);

  useEffect(() => {
    api.wallet().then((data) => setActivity(data.activity.slice(0, 5))).catch(() => undefined);
    api.circles().then((data) => setCircles(data.circles)).catch(() => undefined);
  }, []);

  const owedToYou = circles
    .filter((circle) => circle.status === "active")
    .reduce((sum, circle) => {
      const youAreLender =
        (circle.kind === "lend" && circle.requester_id === user?.id) ||
        (circle.kind === "borrow" && circle.counterparty_id === user?.id);
      return youAreLender ? sum + (circle.amount_kobo - circle.repaid_kobo) : sum;
    }, 0);

  return (
    <AppShell>
      <div className="page">
        <div className="topbar">
          <div>
            <div className="muted">Hello</div>
            <h1>{user?.fullName.split(" ")[0]}</h1>
          </div>
          <Link to="/app/alerts">Alerts</Link>
        </div>
        <div className="sandbox">Sandbox wallet — no real bank money moves in this build.</div>
        <div className="balance">
          <small>Available balance</small>
          <h2>{naira(user?.balanceKobo ?? 0)}</h2>
          <div className="muted" style={{ color: "#c9d7cf", marginTop: 8 }}>
            Account {user?.accountNumber} · Trust {user?.trustScore}
          </div>
        </div>
        <div className="grid-4">
          <Link className="action" to="/app/send">Send</Link>
          <Link className="action" to="/app/receive">Receive</Link>
          <Link className="action" to="/app/fund">Fund</Link>
          <Link className="action" to="/app/claim">Claim</Link>
        </div>
        <div className="card" style={{ marginTop: 16 }}>
          <div className="row"><strong>Circle outstanding</strong><span>{naira(owedToYou)}</span></div>
          <p className="muted">Money you lent that is still on record.</p>
        </div>
        <h3>Recent activity</h3>
        <div className="list">
          {activity.map((item) => (
            <div className="card row" key={item.id}>
              <div>
                <strong>{item.description}</strong>
                <div className="muted">{item.counterparty ?? item.category}</div>
              </div>
              <span>{item.direction === "credit" ? "+" : "-"}{naira(item.amount_kobo)}</span>
            </div>
          ))}
        </div>
      </div>
    </AppShell>
  );
}

function MoneyForm({
  title,
  submitLabel,
  onSubmit,
  extra,
}: {
  title: string;
  submitLabel: string;
  extra?: ReactNode;
  onSubmit: (form: FormData) => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>{title}</h1><Link to="/app">Back</Link></div>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setError("");
            setOk("");
            try {
              await onSubmit(new FormData(event.currentTarget));
              setOk("Done");
            } catch (err) {
              setError(err instanceof Error ? err.message : "Failed");
            }
          }}
        >
          {extra}
          {error && <p className="error">{error}</p>}
          {ok && <p className="success">{ok}</p>}
          <button className="btn" type="submit">{submitLabel}</button>
        </form>
      </div>
    </AppShell>
  );
}

function SendPage() {
  const { refreshUser } = useAuth();
  const [name, setName] = useState("");
  return (
    <MoneyForm
      title="Send money"
      submitLabel="Send"
      extra={
        <>
          <Field label="Phone or account number">
            <input
              name="recipient"
              required
              onBlur={async (event) => {
                try {
                  const result = await api.lookup(event.target.value);
                  setName(result.user.fullName);
                } catch {
                  setName("");
                }
              }}
            />
          </Field>
          {name && <p className="success">Recipient: {name}</p>}
          <Field label="Amount (₦)"><input name="amount" type="number" min="1" step="0.01" required /></Field>
          <Field label="Note"><input name="note" /></Field>
          <Field label="Transaction PIN"><input name="pin" type="password" inputMode="numeric" required /></Field>
        </>
      }
      onSubmit={async (form) => {
        await api.transfer({
          recipient: String(form.get("recipient")),
          amount: Number(form.get("amount")),
          note: String(form.get("note") ?? ""),
          pin: String(form.get("pin")),
          idempotencyKey: crypto.randomUUID(),
        });
        await refreshUser();
      }}
    />
  );
}

function ReceivePage() {
  const { user } = useAuth();
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Receive</h1><Link to="/app">Back</Link></div>
        <div className="card">
          <div className="muted">Your KinPay account</div>
          <h2>{user?.accountNumber}</h2>
          <p>Share this number or your phone {user?.phone} to receive money from another KinPay user.</p>
        </div>
        <Link className="btn secondary" to="/app/circle" style={{ display: "block", textAlign: "center", textDecoration: "none" }}>
          Request with Circle
        </Link>
      </div>
    </AppShell>
  );
}

function FundPage() {
  const { user, refreshUser } = useAuth();
  return (
    <MoneyForm
      title="Fund wallet"
      submitLabel="Simulate bank transfer"
      extra={
        <>
          <div className="card">Transfer to {user?.accountNumber}. In sandbox, this credits immediately.</div>
          <Field label="Amount (₦)"><input name="amount" type="number" min="1" required /></Field>
          <Field label="Transaction PIN"><input name="pin" type="password" required /></Field>
        </>
      }
      onSubmit={async (form) => {
        await api.fund(Number(form.get("amount")), String(form.get("pin")));
        await refreshUser();
      }}
    />
  );
}

function CirclePage() {
  const { user, refreshUser } = useAuth();
  const [circles, setCircles] = useState<Circle[]>([]);
  const [error, setError] = useState("");

  const load = () => api.circles().then((data) => setCircles(data.circles));
  useEffect(() => { void load(); }, []);

  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Circle</h1><Link to="/app/circle/new">New</Link></div>
        {error && <p className="error">{error}</p>}
        <div className="list">
          {circles.map((circle) => {
            const remaining = circle.amount_kobo - circle.repaid_kobo;
            const pendingForYou = circle.status === "pending" && circle.counterparty_id === user?.id;
            const youBorrow =
              (circle.kind === "lend" && circle.counterparty_id === user?.id) ||
              (circle.kind === "borrow" && circle.requester_id === user?.id);
            return (
              <div className="card" key={circle.id}>
                <div className="row">
                  <strong>{circle.reason}</strong>
                  <span className="pill">{circle.status}</span>
                </div>
                <p className="muted">
                  {circle.requester_name} → {circle.counterparty_name} · {naira(remaining)} left
                  {circle.due_date ? ` · due ${circle.due_date}` : ""}
                </p>
                {pendingForYou && (
                  <div className="grid-2">
                    <button className="btn" onClick={async () => {
                      const pin = prompt("Enter PIN to approve") ?? "";
                      try { await api.respondCircle(circle.id, "approve", pin); await load(); await refreshUser(); }
                      catch (err) { setError(err instanceof Error ? err.message : "Failed"); }
                    }}>Approve</button>
                    <button className="btn ghost" onClick={async () => { await api.respondCircle(circle.id, "reject"); await load(); }}>Decline</button>
                  </div>
                )}
                {circle.status === "active" && youBorrow && (
                  <button className="btn secondary" onClick={async () => {
                    const amount = Number(prompt("Repay amount in naira") ?? "0");
                    const pin = prompt("PIN") ?? "";
                    try { await api.repayCircle(circle.id, amount, pin); await load(); await refreshUser(); }
                    catch (err) { setError(err instanceof Error ? err.message : "Failed"); }
                  }}>Repay</button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </AppShell>
  );
}

function NewCirclePage() {
  return (
    <MoneyForm
      title="New Circle"
      submitLabel="Save Circle"
      extra={
        <>
          <Field label="Their phone or account"><input name="counterparty" required /></Field>
          <Field label="Type">
            <select name="kind">
              <option value="borrow">Request / borrow</option>
              <option value="lend">Lend now</option>
            </select>
          </Field>
          <Field label="Amount (₦)"><input name="amount" type="number" min="1" required /></Field>
          <Field label="Reason"><input name="reason" required /></Field>
          <Field label="Repayment date"><input name="dueDate" type="date" /></Field>
          <Field label="PIN (required to lend)"><input name="pin" type="password" /></Field>
        </>
      }
      onSubmit={async (form) => {
        await api.createCircle({
          counterparty: String(form.get("counterparty")),
          kind: String(form.get("kind")),
          amount: Number(form.get("amount")),
          reason: String(form.get("reason")),
          dueDate: String(form.get("dueDate") || "") || undefined,
          pin: String(form.get("pin") || "") || undefined,
        });
      }}
    />
  );
}

function ClaimPage() {
  const [code, setCode] = useState("");
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Claim money</h1><Link to="/app">Back</Link></div>
        <MoneyInline
          title="Create a claim code"
          onSubmit={async (form) => {
            const result = await api.createClaim(Number(form.get("amount")), String(form.get("pin")), String(form.get("note") ?? ""));
            setCode(result.code);
          }}
        >
          <Field label="Amount (₦)"><input name="amount" type="number" required /></Field>
          <Field label="Note"><input name="note" /></Field>
          <Field label="PIN"><input name="pin" type="password" required /></Field>
        </MoneyInline>
        {code && <div className="sandbox">Share this code: {code}</div>}
        <MoneyInline title="Redeem a code" onSubmit={async (form) => { await api.redeemClaim(String(form.get("code"))); }}>
          <Field label="Claim code"><input name="code" required /></Field>
        </MoneyInline>
      </div>
    </AppShell>
  );
}

function MoneyInline({ title, children, onSubmit }: { title: string; children: ReactNode; onSubmit: (form: FormData) => Promise<void> }) {
  const [error, setError] = useState("");
  return (
    <form className="card" onSubmit={async (event) => {
      event.preventDefault();
      setError("");
      try { await onSubmit(new FormData(event.currentTarget)); }
      catch (err) { setError(err instanceof Error ? err.message : "Failed"); }
    }}>
      <strong>{title}</strong>
      {children}
      {error && <p className="error">{error}</p>}
      <button className="btn" type="submit">Continue</button>
    </form>
  );
}

function PayPage() {
  const [token, setToken] = useState("");
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Pay</h1></div>
        <div className="grid-2">
          <Link className="action" to="/app/bills">Bills & airtime</Link>
          <Link className="action" to="/app/savings">Savings</Link>
          <Link className="action" to="/app/schedule">Schedule</Link>
          <Link className="action" to="/app/payroll">Payroll</Link>
        </div>
        <MoneyInline title="Quick bill" onSubmit={async (form) => {
          const result = await api.payBill({
            category: String(form.get("category")),
            provider: String(form.get("provider")),
            customerRef: String(form.get("customerRef")),
            amount: Number(form.get("amount")),
            pin: String(form.get("pin")),
          });
          setToken(result.token ?? "");
        }}>
          <Field label="Category">
            <select name="category">
              <option value="airtime">Airtime</option>
              <option value="data">Data</option>
              <option value="electricity">Electricity</option>
              <option value="cable">Cable TV</option>
            </select>
          </Field>
          <Field label="Provider"><input name="provider" placeholder="MTN / IKEDC / DSTV" required /></Field>
          <Field label="Phone, meter, or IUC"><input name="customerRef" required /></Field>
          <Field label="Amount (₦)"><input name="amount" type="number" required /></Field>
          <Field label="PIN"><input name="pin" type="password" required /></Field>
        </MoneyInline>
        {token && <div className="sandbox">Electricity token: {token}</div>}
      </div>
    </AppShell>
  );
}

function SavingsPage() {
  const [goals, setGoals] = useState<SavingsGoal[]>([]);
  const load = () => api.savings().then((data) => setGoals(data.goals));
  useEffect(() => { void load(); }, []);
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Savings</h1><Link to="/app/pay">Back</Link></div>
        <MoneyInline title="New goal" onSubmit={async (form) => {
          await api.createSaving(String(form.get("name")), Number(form.get("target")));
          await load();
        }}>
          <Field label="Goal name"><input name="name" required /></Field>
          <Field label="Target (₦)"><input name="target" type="number" required /></Field>
        </MoneyInline>
        {goals.map((goal) => (
          <div className="card" key={goal.id}>
            <div className="row"><strong>{goal.name}</strong><span>{naira(goal.saved_kobo)} / {naira(goal.target_kobo)}</span></div>
            <button className="btn secondary" onClick={async () => {
              const amount = Number(prompt("Amount to save") ?? "0");
              const pin = prompt("PIN") ?? "";
              await api.depositSaving(goal.id, amount, pin);
              await load();
            }}>Add money</button>
          </div>
        ))}
      </div>
    </AppShell>
  );
}

function SchedulePage() {
  const [items, setItems] = useState<Schedule[]>([]);
  useEffect(() => { api.schedules().then((data) => setItems(data.schedules)); }, []);
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Scheduled</h1><Link to="/app/pay">Back</Link></div>
        <MoneyInline title="Schedule a transfer" onSubmit={async (form) => {
          await api.createSchedule({
            recipient: String(form.get("recipient")),
            amount: Number(form.get("amount")),
            cadence: String(form.get("cadence")),
            nextRun: String(form.get("nextRun")),
            pin: String(form.get("pin")),
            note: String(form.get("note") ?? ""),
          });
          const data = await api.schedules();
          setItems(data.schedules);
        }}>
          <Field label="Recipient phone"><input name="recipient" required /></Field>
          <Field label="Amount (₦)"><input name="amount" type="number" required /></Field>
          <Field label="Cadence">
            <select name="cadence"><option value="once">Once</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select>
          </Field>
          <Field label="Next run"><input name="nextRun" type="datetime-local" required /></Field>
          <Field label="PIN"><input name="pin" type="password" required /></Field>
        </MoneyInline>
        {items.map((item) => (
          <div className="card row" key={item.id}>
            <span>{item.recipient_phone}</span>
            <span>{naira(item.amount_kobo)} · {item.cadence}</span>
          </div>
        ))}
      </div>
    </AppShell>
  );
}

function PayrollPage() {
  return (
    <MoneyForm
      title="Payroll"
      submitLabel="Pay staff"
      extra={
        <>
          <p className="lede">One line per person: phone,amount</p>
          <Field label="Staff list"><textarea name="list" rows={6} placeholder={"08022222222,25000\n08033333333,18000"} required /></Field>
          <Field label="PIN"><input name="pin" type="password" required /></Field>
        </>
      }
      onSubmit={async (form) => {
        const items = String(form.get("list")).split("\n").map((line) => {
          const [phone, amount] = line.split(",");
          return { phone: phone?.trim() ?? "", amount: Number(amount) };
        }).filter((item) => item.phone && item.amount > 0);
        await api.payroll(String(form.get("pin")), items);
      }}
    />
  );
}

function ActivityPage() {
  const [activity, setActivity] = useState<LedgerItem[]>([]);
  useEffect(() => { api.activity().then((data) => setActivity(data.activity)); }, []);
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Activity</h1></div>
        {activity.map((item) => (
          <div className="card row" key={item.id}>
            <div>
              <strong>{item.description}</strong>
              <div className="muted">{new Date(item.created_at).toLocaleString()}</div>
            </div>
            <span>{item.direction === "credit" ? "+" : "-"}{naira(item.amount_kobo)}</span>
          </div>
        ))}
      </div>
    </AppShell>
  );
}

function MePage() {
  const { user, logout, refreshUser } = useAuth();
  const [pin, setPin] = useState("");
  const [kyc, setKyc] = useState("");
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Me</h1></div>
        <div className="card">
          <strong>{user?.fullName}</strong>
          <div className="muted">{user?.email} · {user?.phone}</div>
          <div className="muted">KYC: {user?.kycStatus} · Limit {naira(user?.dailyLimitKobo ?? 0)}</div>
        </div>
        {!user?.hasPin && (
          <form className="card" onSubmit={async (event) => { event.preventDefault(); await api.setPin(pin); await refreshUser(); }}>
            <Field label="Set 4-digit PIN"><input value={pin} onChange={(e) => setPin(e.target.value)} /></Field>
            <button className="btn">Save PIN</button>
          </form>
        )}
        {user?.kycStatus !== "verified" && (
          <form className="card" onSubmit={async (event) => { event.preventDefault(); await api.kyc("bvn", kyc); await refreshUser(); }}>
            <Field label="BVN or NIN (11 digits)"><input value={kyc} onChange={(e) => setKyc(e.target.value)} /></Field>
            <button className="btn">Verify identity</button>
          </form>
        )}
        <Link className="card" to="/privacy" style={{ display: "block", textDecoration: "none" }}>Privacy policy</Link>
        <button className="btn ghost" onClick={() => void logout()}>Sign out</button>
      </div>
    </AppShell>
  );
}

function AlertsPage() {
  const [items, setItems] = useState<{ id: string; title: string; body: string }[]>([]);
  useEffect(() => {
    api.notifications().then((data) => setItems(data.notifications));
    void api.readNotifications();
  }, []);
  return (
    <AppShell>
      <div className="page">
        <div className="topbar"><h1>Alerts</h1><Link to="/app">Back</Link></div>
        {items.map((item) => (
          <div className="card" key={item.id}><strong>{item.title}</strong><p className="muted">{item.body}</p></div>
        ))}
      </div>
    </AppShell>
  );
}

function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Phone>
      <div className="page">
        <div className="topbar"><h1>{title}</h1><Link to="/">Home</Link></div>
        {children}
      </div>
    </Phone>
  );
}

export function App() {
  const gated = useMemo(() => (page: ReactNode) => <Guard>{page}</Guard>, []);
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<AuthForm mode="login" />} />
      <Route path="/signup" element={<AuthForm mode="signup" />} />
      <Route path="/download" element={
        <LegalPage title="Get the Android app">
          <p>Install the KinPay APK on your phone, or add this site to your home screen. A Play Store listing needs your Google Play Console account; the signed package is prepared for that upload.</p>
          <p><a href="/kinpay.apk">Download KinPay APK</a></p>
        </LegalPage>
      } />
      <Route path="/privacy" element={
        <LegalPage title="Privacy">
          <p>KinPay stores account, KYC, device, and transaction records to operate the wallet, Circle, claims, and bill payments. We do not sell personal data. This demo build uses sandbox balances, not licensed deposit accounts.</p>
        </LegalPage>
      } />
      <Route path="/terms" element={
        <LegalPage title="Terms">
          <p>You must be 18 or older. Keep your password, PIN, and OTP private. Circle records loans between users; KinPay does not guarantee repayment. Sandbox funds have no cash value.</p>
        </LegalPage>
      } />
      <Route path="/app" element={gated(<HomePage />)} />
      <Route path="/app/send" element={gated(<SendPage />)} />
      <Route path="/app/receive" element={gated(<ReceivePage />)} />
      <Route path="/app/fund" element={gated(<FundPage />)} />
      <Route path="/app/circle" element={gated(<CirclePage />)} />
      <Route path="/app/circle/new" element={gated(<NewCirclePage />)} />
      <Route path="/app/claim" element={gated(<ClaimPage />)} />
      <Route path="/app/pay" element={gated(<PayPage />)} />
      <Route path="/app/bills" element={gated(<PayPage />)} />
      <Route path="/app/savings" element={gated(<SavingsPage />)} />
      <Route path="/app/schedule" element={gated(<SchedulePage />)} />
      <Route path="/app/payroll" element={gated(<PayrollPage />)} />
      <Route path="/app/activity" element={gated(<ActivityPage />)} />
      <Route path="/app/me" element={gated(<MePage />)} />
      <Route path="/app/alerts" element={gated(<AlertsPage />)} />
    </Routes>
  );
}
