import { badRequest } from './errors';
import type { DevelopmentLocationInput } from './models';

export function assertCanonicalBusId(busId: string): void {
  if (!/^bus_\d+$/.test(busId)) {
    throw badRequest('INVALID_BUS_ID', 'busId must use canonical bus_<number> format.');
  }
}

export function assertTripId(tripId: string): void {
  if (!/^trip_[A-Za-z0-9_-]+$/.test(tripId)) {
    throw badRequest('INVALID_ID', 'tripId must use trip_<unique> format.');
  }
}

export function assertNonEmptyId(value: unknown, fieldName: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw badRequest('INVALID_ID', `${fieldName} is required.`);
  }
}

export function assertIsoTimestamp(value: unknown, fieldName: string): asserts value is string {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw badRequest('INVALID_TIMESTAMP', `${fieldName} must be a UTC ISO timestamp string.`);
  }
}

export function assertCoordinate(value: unknown, fieldName: 'latitude' | 'longitude'): asserts value is number {
  const min = fieldName === 'latitude' ? -90 : -180;
  const max = fieldName === 'latitude' ? 90 : 180;

  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw badRequest('INVALID_LOCATION', `${fieldName} must be between ${min} and ${max}.`);
  }
}

export function optionalFiniteNumber(value: unknown, fieldName: string): number | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw badRequest('INVALID_LOCATION', `${fieldName} must be a finite number or null.`);
  }

  return value;
}

export function requiredFiniteNumber(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw badRequest('INVALID_LOCATION', `${fieldName} must be a finite number.`);
  }

  return value;
}

export function optionalHeadingDegrees(value: unknown): number | null {
  const headingDegrees = optionalFiniteNumber(value, 'headingDegrees');

  if (headingDegrees !== null && (headingDegrees < 0 || headingDegrees >= 360)) {
    throw badRequest('INVALID_LOCATION', 'headingDegrees must be greater than or equal to 0 and less than 360.');
  }

  return headingDegrees;
}

export function parseDevelopmentLocationInput(body: unknown): DevelopmentLocationInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw badRequest('INVALID_LOCATION', 'Location payload must be a JSON object.');
  }

  const record = body as Record<string, unknown>;

  assertNonEmptyId(record.tripId, 'tripId');
  assertTripId(record.tripId);
  assertCoordinate(record.latitude, 'latitude');
  assertCoordinate(record.longitude, 'longitude');
  assertIsoTimestamp(record.recordedAt, 'recordedAt');

  return {
    tripId: record.tripId,
    latitude: record.latitude,
    longitude: record.longitude,
    accuracyMeters: optionalFiniteNumber(record.accuracyMeters, 'accuracyMeters'),
    speedMetersPerSecond: optionalFiniteNumber(record.speedMetersPerSecond, 'speedMetersPerSecond'),
    headingDegrees: optionalHeadingDegrees(record.headingDegrees),
    recordedAt: record.recordedAt,
  };
}

export interface RealtimeLocationUpdateInput extends DevelopmentLocationInput {
  busId: string;
  driverId: string;
  accuracyMeters: number;
}

export function parseRealtimeLocationUpdateInput(payload: unknown): RealtimeLocationUpdateInput {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw badRequest('INVALID_LOCATION', 'Location payload must be a JSON object.');
  }

  const record = payload as Record<string, unknown>;

  assertNonEmptyId(record.busId, 'busId');
  assertCanonicalBusId(record.busId);
  assertNonEmptyId(record.driverId, 'driverId');
  assertNonEmptyId(record.tripId, 'tripId');
  assertTripId(record.tripId);
  assertCoordinate(record.latitude, 'latitude');
  assertCoordinate(record.longitude, 'longitude');
  assertIsoTimestamp(record.recordedAt, 'recordedAt');

  return {
    busId: record.busId,
    driverId: record.driverId,
    tripId: record.tripId,
    latitude: record.latitude,
    longitude: record.longitude,
    accuracyMeters: requiredFiniteNumber(record.accuracyMeters, 'accuracyMeters'),
    speedMetersPerSecond: optionalFiniteNumber(record.speedMetersPerSecond, 'speedMetersPerSecond'),
    headingDegrees: optionalHeadingDegrees(record.headingDegrees),
    recordedAt: record.recordedAt,
  };
}

export function parseCustomPin(value: unknown): { lat: number; lng: number } | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw badRequest('INVALID_CUSTOM_PIN', 'Custom pin must include latitude and longitude.');
  }
  const raw = value as { lat?: unknown; lng?: unknown; latitude?: unknown; longitude?: unknown };
  const latitude = raw.lat ?? raw.latitude;
  const longitude = raw.lng ?? raw.longitude;
  const numeric = (coordinate: unknown): number => {
    if (typeof coordinate === 'number') return coordinate;
    if (typeof coordinate === 'string' && coordinate.trim() !== '') return Number(coordinate);
    return NaN;
  };
  const lat = numeric(latitude);
  const lng = numeric(longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw badRequest('INVALID_CUSTOM_PIN', 'Custom pin must include valid latitude and longitude.');
  }
  return { lat, lng };
}
