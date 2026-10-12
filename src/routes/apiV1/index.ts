import { Router } from 'express';
import { createRateLimits } from '../../middleware/rateLimits';
import { requireAuth } from '../../auth/httpAuth';
import { createNativeAuthService, type AuthResult, type NativeAuthService } from '../../auth/native/nativeAuthService';
import type { AuthVerifier } from '../../auth/principal';
import type { AuthenticatedPrincipal } from '../../auth/principal';
import { env, isProduction } from '../../config/env';
import { createInMemoryRepositories } from '../../repositories/inMemoryRepositories';
import { createDomainServices, type DomainServices } from '../../services/domainServices';
import { asyncHandler, dataResponse, pathParam } from './helpers';

const refreshCookieName = 'busbuddy_refresh';

export interface ApiV1RouterOptions {
  limits?: ReturnType<typeof createRateLimits>;
  authVerifier?: AuthVerifier;
  nativeAuthService?: NativeAuthService;
  services?: DomainServices;
}

function createDefaultOptions(): Required<ApiV1RouterOptions> {
  const repositories = createInMemoryRepositories();
  const nativeAuthService = createNativeAuthService(repositories);

  return {
    limits: createRateLimits(),
    authVerifier: nativeAuthService.createVerifier(),
    nativeAuthService,
    services: createDomainServices(repositories),
  };
}

function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  const cookies = header.split(';').map((cookie) => cookie.trim());
  const prefix = `${name}=`;
  const cookie = cookies.find((candidate) => candidate.startsWith(prefix));
  return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : undefined;
}

function setRefreshCookie(res: { setHeader(name: string, value: string): void }, refreshToken: string, expiresAt: string) {
  const maxAge = Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
  const secure = env.authCookieSecure ? '; Secure' : '';
  const sameSite = env.authCookieSecure ? 'None' : 'Lax';
  res.setHeader(
    'Set-Cookie',
    `${refreshCookieName}=${encodeURIComponent(refreshToken)}; HttpOnly; Path=/api/v1/auth; SameSite=${sameSite}; Max-Age=${maxAge}${secure}`,
  );
}

function clearRefreshCookie(res: { setHeader(name: string, value: string): void }) {
  const secure = env.authCookieSecure ? '; Secure' : '';
  const sameSite = env.authCookieSecure ? 'None' : 'Lax';
  res.setHeader('Set-Cookie', `${refreshCookieName}=; HttpOnly; Path=/api/v1/auth; SameSite=${sameSite}; Max-Age=0${secure}`);
}

function authBody(
  req: { headers: { [key: string]: string | string[] | undefined } },
  res: { setHeader(name: string, value: string): void },
  result: AuthResult,
) {
  setRefreshCookie(res, result.tokens.refreshToken, result.tokens.refreshTokenExpiresAt);
  const exposeRefreshToken = req.headers['x-busbuddy-client'] === 'driver-android';
  return {
    user: result.user,
    student: result.student,
    driver: result.driver,
    accessToken: result.tokens.accessToken,
    ...(exposeRefreshToken ? { refreshToken: result.tokens.refreshToken } : {}),
    accessTokenExpiresInSeconds: result.tokens.accessTokenExpiresInSeconds,
    refreshTokenExpiresAt: result.tokens.refreshTokenExpiresAt,
  };
}

function isAdminRole(role: AuthenticatedPrincipal['role']): boolean {
  return role === 'SUPER_ADMIN' || role === 'SUB_ADMIN' || role === 'ADMIN';
}

function isSuperAdminRole(role: AuthenticatedPrincipal['role']): boolean {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

function requireAdminPrincipal(principal: AuthenticatedPrincipal | undefined, res: { status(code: number): { json(body: unknown): void } }) {
  if (!isAdminRole(principal?.role)) {
    res.status(403).json({ error: { code: 'ADMIN_ROLE_REQUIRED', message: 'Admin role is required.' } });
    return null;
  }
  return principal;
}

function requireSuperAdminPrincipal(principal: AuthenticatedPrincipal | undefined, res: { status(code: number): { json(body: unknown): void } }) {
  if (!isSuperAdminRole(principal?.role)) {
    res.status(403).json({ error: { code: 'SUPER_ADMIN_ROLE_REQUIRED', message: 'Super Admin role is required.' } });
    return null;
  }
  return principal;
}

function requireSchedulingAdminPrincipal(principal: AuthenticatedPrincipal | undefined, res: { status(code: number): { json(body: unknown): void } }) {
  if (!isAdminRole(principal?.role)) {
    res.status(403).json({ error: { code: 'ADMIN_ROLE_REQUIRED', message: 'Admin role is required.' } });
    return null;
  }
  return principal;
}

export function createApiV1Router(options: ApiV1RouterOptions | AuthVerifier = {}) {
  const resolvedOptions =
    'verifyIdToken' in options
      ? { ...createDefaultOptions(), authVerifier: options }
      : { ...createDefaultOptions(), ...options };
  const { authVerifier, nativeAuthService, services, limits } = resolvedOptions;
  const apiV1Router = Router();

apiV1Router.get('/', (_req, res) => {
  res.json({
    service: 'BusBuddy API',
    version: 'v1',
    status: 'domain-foundation',
  });
});

apiV1Router.post(
  '/auth/register',
  asyncHandler(async (req, res) => {
    const result = await nativeAuthService.registerStudent(req.body);
    res.status(201).json(dataResponse(authBody(req, res, result)));
  }),
);

apiV1Router.post(
  '/auth/login',
  asyncHandler(async (req, res) => {
    const result = await nativeAuthService.login(req.body);
    res.json(dataResponse(authBody(req, res, result)));
  }),
);

apiV1Router.post(
  '/auth/refresh',
  asyncHandler(async (req, res) => {
    const refreshToken =
      parseCookie(req.headers.cookie, refreshCookieName) ||
      (typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined);

    if (!refreshToken) {
      res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Refresh token is required.' } });
      return;
    }

    const result = await nativeAuthService.refresh(refreshToken);
    res.json(dataResponse(authBody(req, res, result)));
  }),
);

apiV1Router.post(
  '/auth/logout',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    const refreshToken =
      parseCookie(req.headers.cookie, refreshCookieName) ||
      (typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : undefined);
    await nativeAuthService.logout(refreshToken, req.principal?.sessionId);
    clearRefreshCookie(res);
    res.status(204).send();
  }),
);

apiV1Router.post(
  '/auth/change-password',
  requireAuth(authVerifier),
  limits.password,
  asyncHandler(async (req, res) => {
    if (!req.principal?.subjectId) {
      res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Authentication is required.' } });
      return;
    }
    const user = await services.passwords.changePassword(req.principal.subjectId, req.body ?? {});
    clearRefreshCookie(res);
    res.json(dataResponse(user));
  }),
);

apiV1Router.get(
  '/auth/session',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(dataResponse(await nativeAuthService.getSessionProfile(req.principal!.subjectId)));
  }),
);

apiV1Router.get(
  '/auth/me',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    res.json(dataResponse(req.principal));
  }),
);

apiV1Router.get(
  '/admin/dashboard',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.dashboard()));
  }),
);

apiV1Router.get(
  '/admin/users',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.usersList(req.query)));
  }),
);

apiV1Router.post(
  '/admin/users/admins',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.status(201).json(dataResponse(await services.admin.createAdminUser(req.body ?? {})));
  }),
);

apiV1Router.post(
  '/admin/users/students',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.status(410).json({ error: { code: 'STUDENT_SELF_REGISTRATION_REQUIRED', message: 'Students now create their own account from the Student sign-in page.' } });
  }),
);

apiV1Router.patch(
  '/admin/users/:userId/status',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.updateUserStatus(pathParam(req.params, 'userId'), req.body ?? {})));
  }),
);

apiV1Router.patch(
  '/admin/users/:userId/password',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.resetUserPassword(pathParam(req.params, 'userId'), req.body ?? {})));
  }),
);

apiV1Router.delete(
  '/admin/users/:userId',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.deleteUser(pathParam(req.params, 'userId'))));
  }),
);

apiV1Router.get(
  '/admin/student-whitelist',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.studentWhitelistList()));
  }),
);

apiV1Router.post(
  '/admin/student-whitelist',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    const principal = requireSuperAdminPrincipal(req.principal, res);
    if (!principal) return;
    res.status(201).json(dataResponse(await services.admin.upsertStudentWhitelist(principal.subjectId, req.body ?? {})));
  }),
);

apiV1Router.post(
  '/admin/buses',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.status(201).json(dataResponse(await services.admin.createBus(req.body ?? {})));
  }),
);

apiV1Router.post(
  '/admin/drivers',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSuperAdminPrincipal(req.principal, res)) return;
    res.status(201).json(dataResponse(await services.admin.createDriver(req.body ?? {})));
  }),
);

apiV1Router.patch(
  '/admin/schedules',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSchedulingAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.saveSchedules(req.body ?? {})));
  }),
);

apiV1Router.post(
  '/admin/assignment-presets',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSchedulingAdminPrincipal(req.principal, res)) return;
    res.status(201).json(dataResponse(await services.admin.createPreset(req.body ?? {})));
  }),
);

apiV1Router.patch(
  '/admin/assignment-presets/:presetId',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSchedulingAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.updatePreset(pathParam(req.params, 'presetId'), req.body ?? {})));
  }),
);

apiV1Router.post(
  '/admin/assignment-presets/:presetId/activate',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    const principal = requireSchedulingAdminPrincipal(req.principal, res);
    if (!principal) return;
    res.json(dataResponse(await services.admin.activatePreset(principal.subjectId, pathParam(req.params, 'presetId'))));
  }),
);

apiV1Router.delete(
  '/admin/assignment-presets/:presetId',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (!requireSchedulingAdminPrincipal(req.principal, res)) return;
    res.json(dataResponse(await services.admin.deletePreset(pathParam(req.params, 'presetId'))));
  }),
);

apiV1Router.get(
  '/students/me',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'STUDENT') {
      res.status(403).json({ error: { code: 'STUDENT_ROLE_REQUIRED', message: 'Student role is required.' } });
      return;
    }
    res.json(dataResponse(await services.students.getForUser(req.principal.subjectId)));
  }),
);

apiV1Router.get(
  '/students/me/notifications',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'STUDENT') {
      res.status(403).json({ error: { code: 'STUDENT_ROLE_REQUIRED', message: 'Student role is required.' } });
      return;
    }
    res.json(dataResponse(await services.notifications.listForUser(req.principal.subjectId)));
  }),
);

apiV1Router.patch(
  '/students/me/notifications/:notificationId/read',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'STUDENT') {
      res.status(403).json({ error: { code: 'STUDENT_ROLE_REQUIRED', message: 'Student role is required.' } });
      return;
    }
    res.json(dataResponse(await services.notifications.markRead(req.principal.subjectId, pathParam(req.params, 'notificationId'))));
  }),
);

apiV1Router.patch(
  '/students/me/preferences',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'STUDENT') {
      res.status(403).json({ error: { code: 'STUDENT_ROLE_REQUIRED', message: 'Student role is required.' } });
      return;
    }
    res.json(dataResponse(await services.students.updatePreferences(req.principal.subjectId, req.body ?? {})));
  }),
);

apiV1Router.get(
  '/drivers/me',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'DRIVER') {
      res.status(403).json({ error: { code: 'DRIVER_ROLE_REQUIRED', message: 'Driver role is required.' } });
      return;
    }
    res.json(dataResponse(await services.drivers.getForUser(req.principal.subjectId)));
  }),
);

apiV1Router.get(
  '/drivers/me/assignment',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'DRIVER') {
      res.status(403).json({ error: { code: 'DRIVER_ROLE_REQUIRED', message: 'Driver role is required.' } });
      return;
    }
    const driver = await services.drivers.getForUser(req.principal.subjectId);
    res.json(dataResponse(await services.assignments.getSelectionForDriver(driver.driverId)));
  }),
);

apiV1Router.post(
  '/drivers/me/location',
  requireAuth(authVerifier),
  limits.telemetry,
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'DRIVER') {
      res.status(403).json({ error: { code: 'DRIVER_ROLE_REQUIRED', message: 'Driver role is required.' } });
      return;
    }

    const rawPayload = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const busId = typeof rawPayload.busId === 'string' ? rawPayload.busId : '';
    const driver = await services.drivers.getForUser(req.principal.subjectId);

    await services.buses.get(busId);
    await services.assignments.validateDriverBusAssignment(driver.driverId, busId);

    const location = await services.locations.updateFromDriverRealtime({
      ...rawPayload,
      driverId: driver.driverId,
    });
    res.status(201).json(dataResponse(location));
  }),
);

apiV1Router.post(
  '/trips/start',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'DRIVER') {
      res.status(403).json({ error: { code: 'DRIVER_ROLE_REQUIRED', message: 'Driver role is required.' } });
      return;
    }
    res.status(201).json(dataResponse(await services.trips.startForDriver(req.principal.subjectId, req.body ?? {})));
  }),
);

apiV1Router.post(
  '/trips/:tripId/stop',
  requireAuth(authVerifier),
  asyncHandler(async (req, res) => {
    if (req.principal?.role !== 'DRIVER') {
      res.status(403).json({ error: { code: 'DRIVER_ROLE_REQUIRED', message: 'Driver role is required.' } });
      return;
    }
    res.json(dataResponse(await services.trips.stopForDriver(req.principal.subjectId, pathParam(req.params, 'tripId'))));
  }),
);

// Operational data is only available after sign-in on every client.
apiV1Router.use(['/buses', '/drivers', '/assignments', '/routes', '/stops', '/trips'], requireAuth(authVerifier));

apiV1Router.get(
  '/buses',
  asyncHandler(async (_req, res) => {
    res.json(dataResponse(await services.buses.list()));
  }),
);

apiV1Router.get(
  '/buses/:busId',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.buses.get(pathParam(req.params, 'busId'))));
  }),
);

apiV1Router.get(
  '/buses/:busId/active-trip',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.trips.getActiveForBus(pathParam(req.params, 'busId'))));
  }),
);

apiV1Router.get(
  '/buses/:busId/live-state',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.liveStates.getForBus(pathParam(req.params, 'busId'))));
  }),
);

apiV1Router.get(
  '/buses/:busId/location',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.locations.getCurrentForBus(pathParam(req.params, 'busId'))));
  }),
);

apiV1Router.get(
  '/drivers',
  asyncHandler(async (_req, res) => {
    res.json(dataResponse(await services.drivers.list()));
  }),
);

apiV1Router.get(
  '/drivers/:driverId',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.drivers.get(pathParam(req.params, 'driverId'))));
  }),
);

apiV1Router.get(
  '/drivers/:driverId/assignment',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.assignments.getActiveForDriver(pathParam(req.params, 'driverId'))));
  }),
);

apiV1Router.get(
  '/assignments',
  asyncHandler(async (_req, res) => {
    res.json(dataResponse(await services.assignments.list()));
  }),
);

apiV1Router.get(
  '/routes',
  asyncHandler(async (_req, res) => {
    res.json(dataResponse(await services.routes.list()));
  }),
);

apiV1Router.get(
  '/routes/:routeId',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.routes.get(pathParam(req.params, 'routeId'))));
  }),
);

apiV1Router.get(
  '/stops',
  asyncHandler(async (req, res) => {
    const routeId = typeof req.query.routeId === 'string' ? req.query.routeId : undefined;
    res.json(dataResponse(await services.stops.list({ routeId })));
  }),
);

apiV1Router.get(
  '/stops/:stopId',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.stops.get(pathParam(req.params, 'stopId'))));
  }),
);

apiV1Router.get(
  '/trips',
  asyncHandler(async (_req, res) => {
    res.json(dataResponse(await services.trips.list()));
  }),
);

apiV1Router.get(
  '/trips/:tripId',
  asyncHandler(async (req, res) => {
    res.json(dataResponse(await services.trips.get(pathParam(req.params, 'tripId'))));
  }),
);

if (!isProduction) {
  apiV1Router.post(
    '/dev/buses/:busId/location',
    asyncHandler(async (req, res) => {
      const location = await services.locations.updateFromDevelopmentInjection(
        pathParam(req.params, 'busId'),
        req.body,
      );
      res.status(201).json(dataResponse(location));
    }),
  );
}

  return apiV1Router;
}
