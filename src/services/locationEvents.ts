import type { CurrentBusLocation } from '../domain/models';

type LocationListener = (location: CurrentBusLocation) => void;

export class LocationEventBus {
  private readonly listeners = new Set<LocationListener>();

  subscribe(listener: LocationListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(location: CurrentBusLocation): void {
    for (const listener of this.listeners) {
      listener(location);
    }
  }
}

export const locationEventBus = new LocationEventBus();
