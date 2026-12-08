export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly requestId?: string) {
    super(requestId ? `${message} Reference: ${requestId}` : message);
    this.name = 'ApiError';
  }
}

export async function request(path: string, options?: RequestInit, timeoutMs = 15_000): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const write = options?.method && !['GET', 'HEAD'].includes(options.method.toUpperCase());
  try {
    const response = await fetch(path, { ...options, signal });
    const header = response.headers.get('x-request-id');
    const requestId = header && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(header) ? header : undefined;
    if (response.status === 204) return undefined;
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new ApiError('API unavailable. Check your connection or Container App configuration.', response.status, requestId);
    }
    let result: unknown;
    try {
      result = await response.json();
    } catch (error) {
      if (signal.aborted || error instanceof TypeError) throw error;
      throw new ApiError('The API returned invalid JSON.', response.status, requestId);
    }
    if (!response.ok) {
      const detail = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
        ? result.error : `API request failed (${response.status}).`;
      throw new ApiError(detail, response.status, requestId);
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
    throw error;
  }
}
