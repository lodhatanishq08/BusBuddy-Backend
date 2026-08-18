export interface RealtimeEnvelope<TPayload = unknown> {
  type: string;
  version: 1;
  messageId: string;
  sentAt: string;
  payload: TPayload;
}

export interface RealtimeErrorPayload {
  code:
    | 'AUTH_REQUIRED'
    | 'AUTH_INVALID'
    | 'AUTH_EXPIRED'
    | 'FORBIDDEN'
    | 'INVALID_MESSAGE'
    | 'INVALID_LOCATION'
    | 'BUS_NOT_ASSIGNED'
    | 'TRIP_NOT_ACTIVE'
    | 'RATE_LIMITED'
    | 'SERVER_ERROR';
  message: string;
  recoverable: boolean;
}

export interface PongPayload {
  replyTo: string;
}

export interface BusLocationPayload {
  busId: string;
  tripId: string;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  speedMetersPerSecond: number | null;
  headingDegrees: number | null;
  recordedAt: string;
  status: 'LIVE' | 'STALE' | 'OFFLINE';
}
