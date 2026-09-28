import { describe, expect, it } from 'vitest';
import { parsePushSubscription } from '../src/services/webPushService';

describe('browser push subscriptions', () => {
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/test', keys: { p256dh: 'a'.repeat(87), auth: 'b'.repeat(22) } };
  it('accepts a browser push endpoint', () => expect(parsePushSubscription(subscription)).toEqual(subscription));
  it.each(['http://fcm.googleapis.com/test', 'https://127.0.0.1/', 'https://example.com/', 'https://fcm.googleapis.com.evil.test/', 'https://fcm.googleapis.com:8080/', 'https://user@fcm.googleapis.com/'])(
    'rejects unsafe outbound endpoint %s', (endpoint) => expect(() => parsePushSubscription({ ...subscription, endpoint })).toThrow(),
  );
  it('rejects malformed keys and missing data', () => {
    expect(() => parsePushSubscription(null)).toThrow();
    expect(() => parsePushSubscription({ ...subscription, keys: {} })).toThrow();
  });
});
