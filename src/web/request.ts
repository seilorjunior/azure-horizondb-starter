export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly requestId?: string, readonly retryAfterMs = 0) {
    super(requestId ? `${message} Reference: ${requestId}` : message);
    this.name = 'ApiError';
  }
}

export function retryAfter(value: string | null, now = Date.now()): number {
  if (!value) return 60_000;
  const seconds = /^\d+$/.test(value) ? Number(value) : undefined;
  const milliseconds = seconds === undefined ? Date.parse(value) - now : seconds * 1000;
  return Number.isFinite(milliseconds) && milliseconds >= 0 ? milliseconds : 60_000;
}

export async function request(path: string, options?: RequestInit, timeoutMs = 15_000): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const write = options?.method && !['GET', 'HEAD'].includes(options.method.toUpperCase());
  try {
    const response = await fetch(path, { ...options, signal });
    const header = response.headers.get('x-request-id');
    const requestId = header && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(header) ? header : undefined;
    const wait = response.status === 429 ? retryAfter(response.headers.get('retry-after')) : 0;
    const recovery = response.status === 429 ? ` Wait ${Math.ceil(wait / 1000)} seconds before trying again.`
      : response.status === 401 ? ' Sign in again to continue.'
      : response.status >= 500 ? ' Service unavailable. Refresh to check the latest state before retrying a change.' : '';
    if (response.status === 204) return undefined;
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new ApiError(`API unavailable. Check your connection or Container App configuration.${recovery}`, response.status, requestId, wait);
    }
    let result: unknown;
    try {
      result = await response.json();
    } catch (error) {
      if (signal.aborted || error instanceof TypeError) throw error;
      throw new ApiError(`The API returned invalid JSON.${recovery}`, response.status, requestId, wait);
    }
    if (!response.ok) {
      const detail = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
        ? result.error : `API request failed (${response.status}).`;
      throw new ApiError(`${detail}${recovery}`, response.status, requestId, wait);
    }
    return result;
  } catch (error) {
    if (timeout.aborted) {
      throw new ApiError(write
        ? 'Request timed out. The change may have completed; refresh before submitting again.'
        : 'Request timed out. Check your connection and try again.', 0);
    }
    if (write && error instanceof TypeError) {
      throw new ApiError('Connection lost. The change may have completed; refresh before submitting again.', 0);
    }
    if (write && signal.aborted) {
      throw new ApiError('Request cancelled. The change may have completed; refresh before submitting again.', 0);
    }
    if (error instanceof TypeError) {
      throw new ApiError(typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'You are offline. Reconnect, then refresh your notebook. No changes were replayed.'
        : 'Connection lost. Check your connection, then refresh your notebook.', 0);
    }
    throw error;
  }
}
