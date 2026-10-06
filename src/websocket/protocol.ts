import { randomUUID } from 'node:crypto';
import { badRequest } from '../domain/errors';
import type { PongPayload, RealtimeEnvelope, RealtimeErrorPayload } from '../types/realtime';

export function nowIso(): string {
  return new Date().toISOString();
}

export function createEnvelope<TPayload>(
  type: string,
  payload: TPayload,
  messageId = `msg_${randomUUID()}`,
): RealtimeEnvelope<TPayload> {
  return {
    type,
    version: 1,
    messageId,
    sentAt: nowIso(),
    payload,
  };
}

export function createPong(replyTo: string): RealtimeEnvelope<PongPayload> {
  return createEnvelope('pong', { replyTo });
}

export function createError(
  code: RealtimeErrorPayload['code'],
  message: string,
  recoverable = true,
): RealtimeEnvelope<RealtimeErrorPayload> {
  return createEnvelope('error', {
    code,
    message,
    recoverable,
  });
}

export function parseEnvelope(raw: string): RealtimeEnvelope<Record<string, unknown>> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw badRequest('INVALID_MESSAGE', 'Message is not valid JSON.');
  }

  if (!isRecord(parsed)) {
    throw badRequest('INVALID_MESSAGE', 'Message must be a JSON object.');
  }

  if (typeof parsed.type !== 'string' || parsed.type.length === 0) {
    throw badRequest('INVALID_MESSAGE', 'Message type is required.');
  }

  if (parsed.version !== 1) {
    throw badRequest('INVALID_MESSAGE', 'Message version must be 1.');
  }

  if (typeof parsed.messageId !== 'string' || parsed.messageId.length === 0) {
    throw badRequest('INVALID_MESSAGE', 'messageId is required.');
  }

  if (typeof parsed.sentAt !== 'string' || Number.isNaN(Date.parse(parsed.sentAt))) {
    throw badRequest('INVALID_MESSAGE', 'sentAt must be a UTC ISO timestamp string.');
  }

  if (!isRecord(parsed.payload)) {
    throw badRequest('INVALID_MESSAGE', 'payload must be an object.');
  }

  return {
    type: parsed.type,
    version: parsed.version,
    messageId: parsed.messageId,
    sentAt: parsed.sentAt,
    payload: parsed.payload,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
