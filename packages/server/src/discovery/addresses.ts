/** Which of a device's addresses to use. */
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

export interface LocalNetwork {
  address: string;
  netmask: string;
  /** Made by software such as WSL, Docker or a virtual machine: usually only inside this computer. */
  virtual?: boolean;
}

const VIRTUAL_NAME = /^(vEthernet|docker|br-|veth|virbr|vmnet|vboxnet|VMware|VirtualBox)/i;
export const isVirtual = (interfaceName: string) => VIRTUAL_NAME.test(interfaceName);

/** This computer's IPv4 addresses on its networks. */
export function localNetworks(): LocalNetwork[] {
  return Object.entries(networkInterfaces()).flatMap(([name, list]) =>
    (list ?? [])
      .filter((i) => i.family === 'IPv4' && !i.internal)
      .map(({ address, netmask }) => ({ address, netmask, virtual: isVirtual(name) })),
  );
}

const bits = (address: string) =>
  address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);

const special = new BlockList();
special.addSubnet('0.0.0.0', 8);
special.addSubnet('127.0.0.0', 8);
special.addSubnet('224.0.0.0', 3);

/** An address a device can have: not this computer's loopback, multicast or broadcast. */
export const isUsable = (address: string) => isIPv4(address) && !special.check(address);

export function onNetwork(address: string, { address: own, netmask }: LocalNetwork): boolean {
  const size = 2 ** 32 - bits(netmask);
  return Math.floor(bits(address) / size) === Math.floor(bits(own) / size);
}

/**
 * The usable ones, best first: on one of our own networks (a virtual one only if there is no other),
 * then the one it sent from (a computer also announces addresses only it can use, such as a virtual
 * machine's network), then in order.
 */
export function rankAddresses(
  addresses: Iterable<string>,
  sentFrom: ReadonlySet<string>,
  networks: LocalNetwork[],
): string[] {
  const score = (a: string) => {
    const on = networks.filter((n) => onNetwork(a, n));
    const network = on.some((n) => !n.virtual) ? 0 : on.length > 0 ? 2 : 4;
    return network + (sentFrom.has(a) ? 0 : 1);
  };
  return [...new Set(addresses)]
    .filter(isUsable)
    .sort((a, b) => score(a) - score(b) || bits(a) - bits(b));
}
