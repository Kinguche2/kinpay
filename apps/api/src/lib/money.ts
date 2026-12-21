export function nairaToKobo(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Amount must be a positive number");
  }
  const kobo = Math.round(amount * 100);
  if (kobo < 100) {
    throw new Error("Minimum amount is ₦1.00");
  }
  return kobo;
}

export function koboToNaira(kobo: number): number {
  return kobo / 100;
}

export function formatNaira(kobo: number): string {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
  }).format(koboToNaira(kobo));
}
