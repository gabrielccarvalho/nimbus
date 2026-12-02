export const appErrorCodes = [
  "VALIDATION",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "CONFLICT",
  "STALE",
  "INVALID_TRANSITION",
  "DEPENDENCY_MISSING",
  "EXTERNAL",
  "TIMEOUT",
  "CANCELLED",
  "STORAGE",
  "TOO_LARGE",
  "UNSUPPORTED_MEDIA",
  "INTERNAL",
] as const

export type AppErrorCode = (typeof appErrorCodes)[number]

export type AppErrorOptions = {
  cause?: unknown
  details?: Record<string, unknown>
  retryable?: boolean
}

export class AppError extends Error {
  readonly code: AppErrorCode
  readonly details: Record<string, unknown> | undefined
  readonly retryable: boolean | undefined

  constructor(
    code: AppErrorCode,
    message: string,
    options: AppErrorOptions = {}
  ) {
    super(message, { cause: options.cause })
    this.name = "AppError"
    this.code = code
    this.details = options.details
    this.retryable = options.retryable
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError
}

export function toAppError(error: unknown): AppError {
  if (isAppError(error)) return error
  if (error instanceof Error) {
    return new AppError("INTERNAL", error.message, { cause: error })
  }
  return new AppError("INTERNAL", "Unknown error", { cause: error })
}

const nonRetryable: ReadonlySet<AppErrorCode> = new Set([
  "VALIDATION",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "STALE",
  "INVALID_TRANSITION",
  "DEPENDENCY_MISSING",
  "UNSUPPORTED_MEDIA",
  "TOO_LARGE",
  "CANCELLED",
])

const userErrors: ReadonlySet<AppErrorCode> = new Set([
  "VALIDATION",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "CONFLICT",
  "STALE",
  "INVALID_TRANSITION",
  "UNSUPPORTED_MEDIA",
  "TOO_LARGE",
  "CANCELLED",
])

export function isUserError(error: AppError): boolean {
  return userErrors.has(error.code)
}

export function isRetryable(error: AppError): boolean {
  return error.retryable ?? !nonRetryable.has(error.code)
}

export function toUserMessage(error: unknown): string {
  const appError = toAppError(error)
  if (appError.code === "INTERNAL") {
    return "Something went wrong. Check the logs for details."
  }
  return appError.message
}

export type SerializedAppError = {
  code: AppErrorCode
  message: string
}

export type Result<T, E = SerializedAppError> =
  { ok: true; value: T } | { ok: false; error: E }

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value }
}

export function err(error: unknown): Result<never> {
  const appError = toAppError(error)
  return {
    ok: false,
    error: { code: appError.code, message: toUserMessage(appError) },
  }
}

export function assertNever(value: never): never {
  throw new AppError("INTERNAL", `Unexpected value: ${String(value)}`)
}
