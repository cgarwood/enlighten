/** The mDNS socket inside @julusian/bonjour-service, which has no types of its own. */
declare module '@julusian/bonjour-service/multicast-dns/index.js' {
  import type { RemoteInfo } from 'node:dgram';

  interface Answer {
    name: string;
    type: string;
    ttl?: number;
    data?: unknown;
  }
  export interface MulticastDns {
    on(
      event: 'response',
      listener: (
        packet: { answers?: Answer[]; additionals?: Answer[] },
        sender: RemoteInfo,
      ) => void,
    ): this;
    on(event: 'ready', listener: () => void): this;
    on(event: 'error' | 'warning', listener: (error: Error) => void): this;
    query(questions: { name: string; type: string }[]): void;
    destroy(): void;
  }
  export default function open(): MulticastDns;
}
