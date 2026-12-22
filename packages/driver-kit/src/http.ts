import { DriverError } from '@enlighten/core';
import { reasonOf } from './errors.ts';

export interface DeviceRequest<T> extends Omit<RequestInit, 'signal'> {
  /** The device as messages name it: "the Roku", "ProPresenter". */
  device: string;
  /** For the whole exchange, body included. */
  timeoutMs: number;
  read: (response: Response) => Promise<T>;
}

/**
 * An HTTP request to a device, with its body read. No answer throws a `DriverError` a panel can
 * show; what an error status means differs by device, so that is left to the caller.
 */
export async function fetchDevice<T>(
  url: string,
  { device, timeoutMs, read, ...init }: DeviceRequest<T>,
): Promise<{ response: Response; body: T }> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    return { response, body: await read(response) };
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      const name = device.charAt(0).toUpperCase() + device.slice(1);
      throw new DriverError('timeout', `${name} didn’t answer`);
    }
    throw new DriverError('unavailable', `Can’t reach ${device}: ${reasonOf(error)}`);
  }
}
