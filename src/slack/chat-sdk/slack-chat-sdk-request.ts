import type { Request as ExpressRequest } from 'express';
import type { SlackWebhookRequestSummary } from './slack-chat-sdk.types';

function getHeaderValue(
  headers: ExpressRequest['headers'],
  key: string,
): string | undefined {
  const value = headers[key];
  if (Array.isArray(value)) {
    return value.join(', ');
  }
  return value;
}

export function getRawRequestBody(request: ExpressRequest): Buffer {
  const rawBody = (request as ExpressRequest & { rawBody?: Buffer }).rawBody;
  if (rawBody) {
    return rawBody;
  }

  if (Buffer.isBuffer(request.body)) {
    return request.body;
  }

  if (typeof request.body === 'string') {
    return Buffer.from(request.body);
  }

  if (request.body && typeof request.body === 'object') {
    const contentType = getHeaderValue(request.headers, 'content-type') ?? '';
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const normalized = Object.entries(
        request.body as Record<string, string | readonly string[]>,
      ).flatMap(([key, value]) =>
        Array.isArray(value)
          ? value.map((entry) => [key, entry] as [string, string])
          : [[key, value as string] as [string, string]],
      );
      return Buffer.from(
        new URLSearchParams(normalized).toString(),
      );
    }

    return Buffer.from(JSON.stringify(request.body));
  }

  return Buffer.from('');
}

export function toFetchRequest(request: ExpressRequest): Request {
  const protocolHeader =
    getHeaderValue(request.headers, 'x-forwarded-proto') ?? request.protocol;
  const host = getHeaderValue(request.headers, 'x-forwarded-host') ?? request.get('host');
  const url = `${protocolHeader ?? 'http'}://${host ?? 'localhost'}${request.originalUrl}`;
  const headers = new Headers();

  for (const [key, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) {
        headers.append(key, entry);
      }
      continue;
    }
    headers.set(key, value);
  }

  const body = ['GET', 'HEAD'].includes(request.method.toUpperCase())
    ? undefined
    : new Uint8Array(getRawRequestBody(request));

  return new Request(url, {
    body,
    headers,
    method: request.method,
  });
}

export function parseSlackWebhookRequest(
  request: ExpressRequest,
): SlackWebhookRequestSummary {
  const rawBody = getRawRequestBody(request).toString('utf8');
  const contentType = getHeaderValue(request.headers, 'content-type') ?? '';

  if (contentType.includes('application/x-www-form-urlencoded')) {
    const formFields = Object.fromEntries(new URLSearchParams(rawBody).entries());

    if (formFields.payload) {
      try {
        const payload = JSON.parse(formFields.payload) as Record<
          string,
          unknown
        >;
        return {
          contentType,
          formFields,
          kind: 'interactive',
          payload,
          rawBody,
          teamId:
            typeof payload.team === 'object' &&
            payload.team &&
            'id' in payload.team &&
            typeof payload.team.id === 'string'
              ? payload.team.id
              : typeof payload.team_id === 'string'
                ? payload.team_id
                : undefined,
        };
      } catch {
        return {
          contentType,
          formFields,
          kind: 'unknown',
          rawBody,
        };
      }
    }

    if (formFields.command) {
      return {
        contentType,
        formFields,
        kind: 'slash_command',
        payload: formFields,
        rawBody,
        teamId: formFields.team_id,
      };
    }
  }

  try {
    const payload = JSON.parse(rawBody) as Record<string, unknown>;
    if (payload.type === 'url_verification') {
      return {
        challenge:
          typeof payload.challenge === 'string' ? payload.challenge : undefined,
        contentType,
        kind: 'url_verification',
        payload,
        rawBody,
      };
    }

    if (payload.type === 'event_callback') {
      const eventType =
        typeof payload.event === 'object' &&
        payload.event &&
        'type' in payload.event &&
        typeof payload.event.type === 'string'
          ? payload.event.type
          : undefined;

      return {
        contentType,
        eventType,
        kind: 'event_callback',
        payload,
        rawBody,
        teamId: typeof payload.team_id === 'string' ? payload.team_id : undefined,
      };
    }

    return {
      contentType,
      kind: 'unknown',
      payload,
      rawBody,
    };
  } catch {
    return {
      contentType,
      kind: 'unknown',
      rawBody,
    };
  }
}
