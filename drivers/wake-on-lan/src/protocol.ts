/**
 * Wake-on-LAN and a reachability check, as pure-ish helpers.
 *
 * A magic packet is six 0xFF bytes followed by the computer's MAC address sixteen times, sent
 * as a UDP broadcast (usually to port 9). The network card wakes the computer when it sees it.
 *
 * Whether a computer is up is checked by opening TCP connections to a few ports, not by ping:
 * ICMP needs privileges a container doesn't have. A connection that is accepted *or refused*
 * means the computer answered; only silence means it is off.
 */
import net from 'node:net';

const MAC =
  /^([0-9a-f]{2})[:-]?([0-9a-f]{2})[:-]?([0-9a-f]{2})[:-]?([0-9a-f]{2})[:-]?([0-9a-f]{2})[:-]?([0-9a-f]{2})$/i;

/** `aa:bb:cc:dd:ee:ff`, `AA-BB-…` or `aabbccddeeff` to six bytes; undefined if not a MAC. */
export function parseMac(text: string): Buffer | undefined {
  const match = MAC.exec(text.trim());
  if (!match) return undefined;
  return Buffer.from(match.slice(1, 7).map((pair) => parseInt(pair, 16)));
}

export function magicPacket(mac: Buffer): Buffer {
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => mac)]);
}

/** "445, 3389,22" to port numbers; invalid entries are dropped. */
export function parsePorts(text: string): number[] {
  return text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
}

/** Whether `host` answers on `port`: it accepts the connection or refuses it. */
export function probePort(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', (error: NodeJS.ErrnoException) => done(error.code === 'ECONNREFUSED'));
  });
}

/** Whether `host` answers on any of `ports`. Resolves as soon as one does. */
export function probe(host: string, ports: number[], timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let pending = ports.length;
    if (pending === 0) resolve(false);
    for (const port of ports) {
      void probePort(host, port, timeoutMs).then((up) => {
        pending--;
        if (up) resolve(true);
        else if (pending === 0) resolve(false);
      });
    }
  });
}
