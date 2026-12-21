export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function assertFound<T>(value: T | undefined | null, message = "Not found"): T {
  if (value === undefined || value === null) {
    throw new AppError(404, "NOT_FOUND", message);
  }
  return value;
}
