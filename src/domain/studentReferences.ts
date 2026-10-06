import type { BusRepository, RouteRepository, StopRepository } from '../repositories/interfaces';
import { assertCanonicalBusId } from './validation';
import { badRequest, notFound } from './errors';

export async function validateStudentReferences(
  input: { busId?: string | null; routeId?: string | null; pinnedStopId?: string | null },
  repositories: { buses: BusRepository; routes: RouteRepository; stops: StopRepository },
) {
  const bus = input.busId ? (assertCanonicalBusId(input.busId), await repositories.buses.findById(input.busId)) : null;
  if (input.busId && !bus) throw notFound('BUS_NOT_FOUND', 'Bus was not found.');
  if (input.routeId && !(await repositories.routes.findById(input.routeId))) throw notFound('ROUTE_NOT_FOUND', 'Route was not found.');
  if (bus?.routeId && input.routeId && bus.routeId !== input.routeId) throw badRequest('INVALID_ROUTE', 'Route does not belong to the selected bus.');
  if (input.pinnedStopId) {
    const stop = await repositories.stops.findById(input.pinnedStopId);
    if (!stop) throw notFound('STOP_NOT_FOUND', 'Stop was not found.');
    const routeId = input.routeId ?? bus?.routeId;
    if (routeId && stop.routeId !== routeId) throw badRequest('INVALID_STOP', 'Stop does not belong to the selected route.');
  }
}
