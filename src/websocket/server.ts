import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { AuthenticatedPrincipal, AuthVerifier } from '../auth/principal';
import { env } from '../config/env';
import { AppError } from '../domain/errors';
import type { CurrentBusLocation } from '../domain/models';
import { domainServices, type DomainServices } from '../services/domainServices';
import { locationEventBus } from '../services/locationEvents';
import type { BusLocationPayload, RealtimeEnvelope } from '../types/realtime';
import { createEnvelope, createError, createPong, parseEnvelope } from './protocol';
import { logger } from '../utils/logger';
import type { RateLimitRepository } from '../repositories/interfaces';

type ClientRole = 'DRIVER' | 'STUDENT';

interface ConnectionContext {
  connectionId: string;
  role: ClientRole | null;
  driverId: string | null;
  busId: string | null;
  principal: AuthenticatedPrincipal | null;
  authToken: string | null;
  lastState?: string;
}

export interface WebSocketOptions {
  rateLimits?: RateLimitRepository;
  authVerifier?: AuthVerifier;
  services?: DomainServices;
}

export interface WebSocketRuntime {
  server: WebSocketServer;
  clients: Set<WebSocket>;
  connections: Map<WebSocket, ConnectionContext>;
  close: () => Promise<void>;
}

export function attachWebSocketServer(httpServer: Server, options: WebSocketOptions = {}): WebSocketRuntime {
  if (!options.authVerifier) {
    throw new Error('WebSocket authVerifier is required.');
  }

  const authVerifier = options.authVerifier;
  const services = options.services ?? domainServices;
  const clients = new Set<WebSocket>();
  const connections = new Map<WebSocket, ConnectionContext>();
  const telemetryWindows = new Map<string, { hits: number; resetAt: number }>();
  const consumeTelemetry = async (userId: string) => {
    let hits: number;
    if (options.rateLimits) {
      hits = (await options.rateLimits.increment(`telemetry:${userId}`, 60_000)).totalHits;
    } else {
      const now = Date.now();
      for (const [key, window] of telemetryWindows) if (window.resetAt <= now) telemetryWindows.delete(key);
      const window = telemetryWindows.get(userId) ?? { hits: 0, resetAt: now + 60_000 };
      hits = ++window.hits;
      telemetryWindows.set(userId, window);
    }
    if (hits > 300) throw new AppError(429, 'RATE_LIMITED', 'Too many location updates. Retry after one minute.');
  };
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const pathname = request.url?.split('?')[0];
    if (pathname !== '/ws') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
      return;
    }
    const origin = request.headers.origin;
    if (origin && !env.corsOrigins.includes(origin)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => wss.emit('connection', client, request));
  };
  httpServer.on('upgrade', upgrade);
  const stateRequests = new Map<string, Promise<void>>();
  let closing = false;
  let sweeping = false;
  const publishState = (busId: string): Promise<void> => {
    if (closing) return Promise.resolve();
    if (stateRequests.has(busId)) return stateRequests.get(busId)!;
    const viewers = [...connections].filter(([, context]) => context.role === 'STUDENT' && context.busId === busId);
    if (!viewers.length) return Promise.resolve();
    const pending = services.liveStates.getForBus(busId).then((state) => {
      const signature = JSON.stringify(state);
      const frame = JSON.stringify(createEnvelope('bus_live_state', state));
      for (const [socket, context] of viewers) {
        if (!closing && socket.readyState === WebSocket.OPEN && context.busId === busId && context.lastState !== signature) {
          context.lastState = signature;
          if (socket.bufferedAmount > 256 * 1024) socket.close(1013, 'Client is too slow');
          else socket.send(frame);
        }
      }
    }).catch((error) => logger.warn('Live state broadcast failed', { busId, message: error instanceof Error ? error.message : 'Unknown error' }))
      .finally(() => { stateRequests.delete(busId); });
    stateRequests.set(busId, pending);
    return pending;
  };
  const unsubscribeFromLocations = locationEventBus.subscribe((location) => {
    broadcastToStudents(connections, createEnvelope('bus_location', toBusLocationPayload(location)));
    void publishState(location.busId);
  });
  const statusSweep = setInterval(() => {
    if (sweeping || closing) return;
    sweeping = true;
    void services.locations.refreshStatuses().then(async () => {
      const busIds = new Set([...connections.values()].filter((context) => context.role === 'STUDENT' && context.busId).map((context) => context.busId!));
      await Promise.all([...busIds].map(publishState));
    }).catch((error) => {
      logger.warn('Bus status refresh failed', {
        message: error instanceof Error ? error.message : 'Unknown status refresh error',
      });
    }).finally(() => { sweeping = false; });
  }, env.busStatusSweepSeconds * 1000);
  statusSweep.unref();

  wss.on('connection', (socket, request) => {
    clients.add(socket);
    const context: ConnectionContext = {
      connectionId: `connection_${clients.size}_${Date.now()}`,
      role: null,
      driverId: null,
      busId: null,
      principal: null,
      authToken: null,
    };
    connections.set(socket, context);
    logger.info('WebSocket client connected', {
      path: request.url,
      clients: clients.size,
    });

    socket.send(JSON.stringify(createEnvelope('connection_ack', { connectionId: context.connectionId, serverTime: new Date().toISOString() })));

    const authTimeout = setTimeout(() => { if (!context.principal) socket.close(1008, 'Authentication required'); }, 10000);
    authTimeout.unref();
    let alive = true;
    let checkingAuth = false;
    socket.on('pong', () => { alive = true; });
    const heartbeat = setInterval(() => {
      if (!alive) { socket.terminate(); return; }
      alive = false;
      socket.ping();
      if (context.authToken && !checkingAuth) {
        checkingAuth = true;
        void authVerifier.verifyIdToken(context.authToken).catch(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify(createError('AUTH_INVALID', 'Please sign in again.', false)));
            socket.close(1008, 'Authentication expired');
          }
        }).finally(() => { checkingAuth = false; });
      }
    }, 30000);
    heartbeat.unref();
    let queue = Promise.resolve();
    let pendingMessages = 0;

    socket.on('message', (data) => {
      const raw = data.toString();

      if (++pendingMessages > 32) { socket.close(1008, 'Too many pending messages'); return; }
      // Authenticate hello before processing GPS frames arriving immediately after it.
      queue = queue.then(async () => {
        if (socket.readyState !== WebSocket.OPEN) return;
        await handleMessage(socket, connections, raw, authVerifier, services, consumeTelemetry);
        if (context.role === 'STUDENT' && context.busId && context.lastState === undefined) await publishState(context.busId);
      }).catch((error) => {
        const { code, message } = toRealtimeError(error);
        logger.warn('WebSocket message rejected', {
          connectionId: context.connectionId,
          role: context.role,
          code,
          message,
        });
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(createError(code, message)));
      }).finally(() => { pendingMessages -= 1; });
    });

    socket.on('close', () => {
      clearTimeout(authTimeout);
      clearInterval(heartbeat);
      const closedContext = connections.get(socket);
      clients.delete(socket);
      connections.delete(socket);
      logger.info('WebSocket client disconnected', {
        connectionId: closedContext?.connectionId,
        role: closedContext?.role,
        driverId: closedContext?.driverId,
        busId: closedContext?.busId,
        clients: clients.size,
      });
    });

    socket.on('error', (error) => {
      logger.warn('WebSocket client error', {
        message: error.message,
      });
    });
  });

  wss.on('error', (error) => {
    logger.error('WebSocket server error', {
      message: error.message,
    });
  });

  return {
    server: wss,
    clients,
    connections,
    close: () =>
      new Promise<void>((resolve, reject) => {
        unsubscribeFromLocations();
        httpServer.off('upgrade', upgrade);
        closing = true;
        clearInterval(statusSweep);

        for (const client of clients) {
          client.close(1001, 'Server shutting down');
        }

        wss.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      }),
  };
}

async function handleMessage(
  socket: WebSocket,
  connections: Map<WebSocket, ConnectionContext>,
  raw: string,
  authVerifier: AuthVerifier,
  services: DomainServices,
  consumeTelemetry: (userId: string) => Promise<void>,
): Promise<void> {
  const context = connections.get(socket);

  if (!context) {
    throw new Error('Connection context was not found.');
  }

  try {
        const envelope = parseEnvelope(raw);

        if (envelope.type === 'ping') {
          socket.send(JSON.stringify(createPong(envelope.messageId)));
          return;
        }

    if (envelope.type === 'client_hello') {
      await handleClientHello(socket, connections, context, envelope, authVerifier, services);
      return;
    }

    if (envelope.type === 'location_update') {
      if (context.authToken) await authVerifier.verifyIdToken(context.authToken);
      if (context.role === 'DRIVER' && context.principal) await consumeTelemetry(context.principal.subjectId);
      await handleLocationUpdate(socket, context, envelope, services);
      return;
    }

    socket.send(JSON.stringify(createError('INVALID_MESSAGE', `Unsupported message type: ${envelope.type}`)));
  } catch (error) {
    logger.warn('Malformed WebSocket message', {
      connectionId: context.connectionId,
      reason: error instanceof Error ? error.message : 'Unknown parse error',
    });
    throw error;
  }
}

async function handleClientHello(
  socket: WebSocket,
  connections: Map<WebSocket, ConnectionContext>,
  context: ConnectionContext,
  envelope: RealtimeEnvelope<Record<string, unknown>>,
  authVerifier: AuthVerifier,
  services: DomainServices,
): Promise<void> {
  const role = envelope.payload.role;
  const authToken = envelope.payload.authToken;

  if (role !== 'DRIVER' && role !== 'STUDENT') {
    throw new AppError(400, 'INVALID_MESSAGE', 'client_hello payload.role must be DRIVER or STUDENT.');
  }

  if (typeof authToken !== 'string' || authToken.length === 0) {
    throw new AppError(401, 'AUTH_REQUIRED', 'client_hello payload.authToken is required.');
  }

  const principal = await authVerifier.verifyIdToken(authToken);

  if (role === 'STUDENT') {
    if (!principal.role || !['STUDENT', 'SUPER_ADMIN', 'SUB_ADMIN', 'ADMIN'].includes(principal.role)) {
      throw new AppError(403, 'FORBIDDEN', 'A student or admin account is required to view buses.');
    }
    const selectedBusId = envelope.payload.busId;
    if (selectedBusId !== undefined) {
      if (typeof selectedBusId !== 'string') throw new AppError(400, 'INVALID_BUS_ID', 'Select a valid bus.');
      await services.buses.get(selectedBusId);
    }
    context.role = 'STUDENT';
    context.driverId = null;
    context.busId = typeof selectedBusId === 'string' ? selectedBusId : null;
    context.principal = principal;
    context.authToken = authToken;
    context.lastState = undefined;
    logger.info('Student WS registered', {
      connectionId: context.connectionId,
      subjectId: principal.subjectId,
    });
    socket.send(JSON.stringify(createEnvelope('ack', { acknowledgedMessageId: envelope.messageId, role, subjectId: principal.subjectId })));
    return;
  }

  const driverId = envelope.payload.driverId;
  const busId = envelope.payload.busId;

  if (typeof driverId !== 'string' || driverId.length === 0) {
    throw new AppError(400, 'INVALID_MESSAGE', 'Driver client_hello requires driverId.');
  }

  if (principal.role !== 'DRIVER') {
    throw new AppError(403, 'FORBIDDEN', 'Driver WebSocket registration requires a Driver account.');
  }

  const driver = await services.drivers.get(driverId);
  if (driver.userId !== principal.subjectId) {
    throw new AppError(403, 'FORBIDDEN', 'Driver identity must match the authenticated principal.');
  }

  if (typeof busId !== 'string' || busId.length === 0) {
    throw new AppError(400, 'INVALID_MESSAGE', 'Driver client_hello requires busId.');
  }

  await services.buses.get(busId);
  await services.assignments.validateDriverBusAssignment(driverId, busId);

  const duplicate = [...connections.values()].find(
    (candidate) =>
      candidate !== context &&
      candidate.role === 'DRIVER' &&
      candidate.driverId === driverId &&
      candidate.busId === busId,
  );

  if (duplicate) {
    logger.warn('Duplicate Driver WS connection detected', {
      driverId,
      busId,
      existingConnectionId: duplicate.connectionId,
      newConnectionId: context.connectionId,
    });
  }

  context.role = 'DRIVER';
  context.driverId = driverId;
  context.busId = busId;
  context.principal = principal;
  context.authToken = authToken;

  logger.info('Driver WS registered', {
    connectionId: context.connectionId,
    driverId,
    busId,
    subjectId: principal.subjectId,
  });

  socket.send(JSON.stringify(createEnvelope('ack', { acknowledgedMessageId: envelope.messageId, role, driverId, busId, subjectId: principal.subjectId })));
}

async function handleLocationUpdate(
  socket: WebSocket,
  context: ConnectionContext,
  envelope: RealtimeEnvelope<Record<string, unknown>>,
  services: DomainServices,
): Promise<void> {
  if (context.role !== 'DRIVER') {
    throw new AppError(401, 'AUTH_REQUIRED', 'location_update requires a registered DRIVER connection.');
  }

  const registeredDriverId = context.driverId;
  const registeredBusId = context.busId;

  if (!registeredDriverId || !registeredBusId) {
    throw new AppError(401, 'AUTH_REQUIRED', 'Driver connection is missing registration details.');
  }

  if (envelope.payload.driverId !== registeredDriverId || envelope.payload.busId !== registeredBusId) {
    throw new AppError(403, 'BUS_NOT_ASSIGNED', 'location_update driverId and busId must match the registered Driver connection.');
  }

  await services.assignments.validateDriverBusAssignment(registeredDriverId, registeredBusId);
  const location = await services.locations.updateFromDriverRealtime(envelope.payload);

  logger.info('Location accepted', {
    connectionId: context.connectionId,
    driverId: registeredDriverId,
    busId: location.busId,
    tripId: location.tripId,
  });

  socket.send(JSON.stringify(createEnvelope('ack', { acknowledgedMessageId: envelope.messageId })));
}

function toRealtimeError(error: unknown): { code: Parameters<typeof createError>[0]; message: string } {
  const code = (error instanceof AppError ? error.code : (error as { code?: string })?.code) as string | undefined;

  if (code === 'BUS_NOT_ASSIGNED') return { code: 'BUS_NOT_ASSIGNED', message: (error as Error).message };
  if (code === 'RATE_LIMITED') return { code, message: 'Too many location updates. Retry after one minute.' };
  if (code === 'TRIP_NOT_ACTIVE' || code === 'TRIP_NOT_FOUND') return { code: 'TRIP_NOT_ACTIVE', message: (error as Error).message };
  if (code === 'AUTH_REQUIRED' || code === 'AUTH_INVALID' || code === 'AUTH_EXPIRED' || code === 'FORBIDDEN') {
    return { code, message: code.startsWith('AUTH_') ? 'Authentication token is invalid or expired.' : 'Access denied.' };
  }
  if (code === 'INVALID_LOCATION' || code === 'INVALID_BUS_ID' || code === 'BUS_NOT_FOUND') {
    return { code: 'INVALID_LOCATION', message: (error as Error).message };
  }

  if (error instanceof AppError && error.statusCode < 500) return { code: 'INVALID_MESSAGE', message: error.message };
  return { code: 'SERVER_ERROR', message: 'Internal server error.' };
}

function broadcastToStudents<TPayload>(
  connections: Map<WebSocket, ConnectionContext>,
  envelope: RealtimeEnvelope<TPayload>,
): void {
  const message = JSON.stringify(envelope);

  for (const [client, context] of connections.entries()) {
    if (context.role === 'STUDENT' && context.busId === null && client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  }
}

function toBusLocationPayload(location: CurrentBusLocation): BusLocationPayload {
  return {
    busId: location.busId,
    tripId: location.tripId,
    latitude: location.latitude,
    longitude: location.longitude,
    accuracyMeters: location.accuracyMeters,
    speedMetersPerSecond: location.speedMetersPerSecond,
    headingDegrees: location.headingDegrees,
    recordedAt: location.recordedAt,
    status: location.status,
  };
}
