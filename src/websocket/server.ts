import type { Server } from 'node:http';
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

type ClientRole = 'DRIVER' | 'STUDENT';

interface ConnectionContext {
  connectionId: string;
  role: ClientRole | null;
  driverId: string | null;
  busId: string | null;
  principal: AuthenticatedPrincipal | null;
}

export interface WebSocketOptions {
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
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  const unsubscribeFromLocations = locationEventBus.subscribe((location) => {
    broadcastToStudents(connections, createEnvelope('bus_location', toBusLocationPayload(location)));
  });
  const statusSweep = setInterval(() => {
    void services.locations.refreshStatuses().catch((error) => {
      logger.warn('Bus status refresh failed', {
        message: error instanceof Error ? error.message : 'Unknown status refresh error',
      });
    });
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
    };
    connections.set(socket, context);
    logger.info('WebSocket client connected', {
      path: request.url,
      clients: clients.size,
    });

    socket.send(JSON.stringify(createEnvelope('connection_ack', { connectionId: context.connectionId, serverTime: new Date().toISOString() })));

    socket.on('message', (data) => {
      const raw = data.toString();

      void handleMessage(socket, connections, raw, authVerifier, services).catch((error) => {
        const { code, message } = toRealtimeError(error);
        logger.warn('WebSocket message rejected', {
          connectionId: context.connectionId,
          role: context.role,
          code,
          message,
        });
        socket.send(JSON.stringify(createError(code, message)));
      });
    });

    socket.on('close', () => {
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
    context.role = 'STUDENT';
    context.driverId = null;
    context.busId = null;
    context.principal = principal;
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
  if (error instanceof AppError) {
    if (error.code === 'BUS_NOT_ASSIGNED') return { code: 'BUS_NOT_ASSIGNED', message: error.message };
    if (error.code === 'TRIP_NOT_ACTIVE') return { code: 'TRIP_NOT_ACTIVE', message: error.message };
    if (error.code === 'AUTH_REQUIRED' || error.code === 'AUTH_INVALID' || error.code === 'AUTH_EXPIRED' || error.code === 'FORBIDDEN') {
      return { code: error.code, message: error.message };
    }
    if (error.code === 'INVALID_LOCATION' || error.code === 'INVALID_BUS_ID' || error.code === 'BUS_NOT_FOUND') {
      return { code: 'INVALID_LOCATION', message: error.message };
    }
  }

  if (error instanceof Error) {
    return { code: 'INVALID_MESSAGE', message: error.message };
  }

  return { code: 'INVALID_MESSAGE', message: 'Malformed WebSocket message.' };
}

function broadcastToStudents<TPayload>(
  connections: Map<WebSocket, ConnectionContext>,
  envelope: RealtimeEnvelope<TPayload>,
): void {
  const message = JSON.stringify(envelope);

  for (const [client, context] of connections.entries()) {
    if (context.role === 'STUDENT' && client.readyState === WebSocket.OPEN) {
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
