/** The server's own condition: `GET /api/system`, for admins. */
export interface SystemInfo {
  version: string;
  /** The computer it runs on. */
  hostname: string;
  /** Seconds since the server started. */
  uptime: number;
  /** The server's clock (ms), and the time zone it runs time triggers in. */
  now: number;
  timeZone: string;
  /** The computer's memory, in bytes. */
  memory: { total: number; free: number };
  /** The disk the configuration is on, in bytes; absent if it can't be told. */
  disk?: { total: number; free: number };
}
