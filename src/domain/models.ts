export interface Bus {
  busId: string;
  displayNumber: string;
  displayName: string;
  routeId?: string | null;
  active: boolean;
}

export type UserRole = 'STUDENT' | 'DRIVER' | 'SUPER_ADMIN' | 'SUB_ADMIN' | 'ADMIN';
export type AccountStatus = 'ACTIVE' | 'SUSPENDED' | 'BANNED' | 'REVOKED';

export interface User {
  userId: string;
  email: string | null;
  username?: string | null;
  role: UserRole;
  active: boolean;
  status: AccountStatus;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuthCredential {
  userId: string;
  passwordHash: string;
  passwordSalt: string;
  scryptN: number;
  scryptR: number;
  scryptP: number;
  keyLength: number;
}

export interface AuthSession {
  sessionId: string;
  userId: string;
  refreshTokenHash: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface StudentProfile {
  studentId: string;
  userId: string;
  name: string;
  email: string | null;
  studentCode: string | null;
  busId: string | null;
  routeId: string | null;
  pinnedStopId: string | null;
  stopAlias: string;
  customPin: {
    lat: number;
    lng: number;
  } | null;
}

export interface Driver {
  driverId: string;
  userId?: string | null;
  displayName: string;
  active: boolean;
}

export interface DriverAssignment {
  driverId: string;
  busId: string;
  shift?: BusShift | null;
  assignedAt: string;
  active: boolean;
  scheduleStartTime?: string | null;
  scheduleEndTime?: string | null;
  scheduleActive?: boolean;
  autoStartDue?: boolean;
  trackingWindowActive?: boolean;
  serverTime?: string;
  scheduleTimeZone?: string;
}

export type BusShift = 'MORNING' | 'EVENING';

export interface BusSchedule {
  busId: string;
  shift: BusShift;
  startTime: string | null;
  endTime: string | null;
  active: boolean;
  updatedAt: string;
}

export interface StudentEmailWhitelistEntry {
  email: string;
  createdAt: string;
  createdByUserId: string | null;
}

export interface AssignmentPresetMatch {
  busId: string;
  driverId: string;
}

export interface AssignmentPreset {
  presetId: string;
  name: string;
  shift: BusShift;
  active: boolean;
  matches: AssignmentPresetMatch[];
  createdAt: string;
  updatedAt: string;
}

export type BusTripState =
  | 'NO_TRIP_SCHEDULED_NOW'
  | 'WAITING_FOR_SHIFT'
  | 'WAITING_FOR_DRIVER'
  | 'TRIP_ACTIVE'
  | 'TRIP_COMPLETED'
  | 'SHIFT_ENDED';

export type LocationSignalState = 'LIVE' | 'STALE' | 'OFFLINE' | 'NO_LOCATION_YET' | 'HIDDEN';

export interface BusLiveState {
  busId: string;
  tripState: BusTripState;
  locationState: LocationSignalState;
  withinShiftWindow: boolean;
  shift: BusShift | null;
  scheduleStartTime: string | null;
  scheduleEndTime: string | null;
  activeTripId: string | null;
  lastTripId: string | null;
  location: CurrentBusLocation | null;
  lastUpdatedAt: string | null;
  message: string;
}

export type NotificationType =
  | 'BUS_STARTED'
  | 'BUS_ARRIVING_SOON'
  | 'BUS_NEAR_STOP'
  | 'BUS_LOCATION_UNAVAILABLE'
  | 'DRIVER_NOT_STARTED';

export type NotificationAudience = 'STUDENT' | 'DRIVER' | 'ADMIN';
export type NotificationPriority = 'LOW' | 'NORMAL' | 'HIGH';

export interface BusBuddyNotification {
  notificationId: string;
  type: NotificationType;
  audience: NotificationAudience;
  userId: string;
  busId: string | null;
  tripId: string | null;
  title: string;
  body: string;
  priority: NotificationPriority;
  actionUrl: string | null;
  dedupeKey: string;
  readAt: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface BusRoute {
  routeId: string;
  name: string;
  active: boolean;
}

export interface Stop {
  stopId: string;
  routeId: string;
  name: string;
  latitude: number;
  longitude: number;
  sequence: number;
  active: boolean;
}

export type TripStatus = 'ACTIVE' | 'COMPLETED';

export interface Trip {
  tripId: string;
  busId: string;
  driverId: string;
  routeId: string;
  status: TripStatus;
  startedAt: string;
  endedAt: string | null;
  createdByDeviceId?: string | null;
}

export type BusRealtimeStatus = 'LIVE' | 'STALE' | 'OFFLINE';

export interface CurrentBusLocation {
  busId: string;
  tripId: string;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  speedMetersPerSecond: number | null;
  headingDegrees: number | null;
  recordedAt: string;
  receivedAt: string;
  status: BusRealtimeStatus;
}

export interface LocationHistorySample extends CurrentBusLocation {
  historyId: string;
}

export type DevelopmentLocationInput = {
  tripId: string;
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
  speedMetersPerSecond?: number | null;
  headingDegrees?: number | null;
  recordedAt: string;
};
