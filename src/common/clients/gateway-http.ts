/**
 * Shared low-level HTTP plumbing for POSTing to gateway internal endpoints:
 * builds the request with the `x-internal-key` header and enforces a
 * timeout via AbortController, clearing it exactly once regardless of
 * outcome. Callers own status-code handling, JSON parsing, and error
 * semantics — e.g. InboxClient never throws (it logs and swallows),
 * while GatewayMemoryClient throws so its callers can fall back.
 */
export async function postToGateway(
  url: string,
  body: unknown,
  internalKey: string,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-key': internalKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}
