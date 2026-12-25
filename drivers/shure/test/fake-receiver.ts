/**
 * A fake Shure receiver: answers GET and SET as Shure's command string documents describe. It is
 * built from the same documents as the driver, so it can't catch a misreading of them.
 */
import type { Socket } from 'node:net';
import { FakeTcpServer } from '@enlighten/driver-kit/testing';

export class FakeReceiver extends FakeTcpServer {
  /** Every message received, without its brackets. */
  readonly received: string[] = [];
  /** Answer SETs with REP ERR. */
  refuse = false;
  /** Say nothing at all. */
  silent = false;
  /** Device-wide properties. */
  device: Record<string, string>;
  /** Properties by channel, as written in a REP. */
  readonly channels: Record<string, string>[];

  constructor(device: Record<string, string>, channels: Record<string, string>[]) {
    super();
    this.device = device;
    this.channels = channels;
  }

  protected accept(socket: Socket): void {
    socket.setEncoding('latin1');
    let pending = '';
    socket.on('data', (chunk: string) => {
      pending += chunk;
      const parts = pending.split('>');
      pending = parts.pop()!;
      for (const part of parts) this.#answer(part.replace('<', '').trim());
    });
  }

  send(message: string): void {
    for (const client of this.clients) client.write(`< ${message} >`, 'latin1');
  }

  /** Change a value on the receiver itself, which it then reports. */
  change(channel: number, property: string, value: string): void {
    this.channels[channel - 1]![property] = value;
    this.send(`REP ${channel} ${property} ${value}`);
  }

  #answer(message: string): void {
    this.received.push(message);
    if (this.silent) return;
    const [verb, target, property, value] = message.split(' ');
    if (verb === 'GET' && property === 'ALL') {
      for (const [name, v] of Object.entries(this.device)) this.send(`REP ${name} ${v}`);
      this.channels.forEach((properties, i) => {
        for (const [name, v] of Object.entries(properties)) this.send(`REP ${i + 1} ${name} ${v}`);
      });
      return;
    }
    const channel = Number(target);
    const properties = this.channels[channel - 1];
    if (!properties || property === undefined || !(property in properties)) {
      this.send('REP ERR');
    } else if (verb === 'GET') {
      this.send(`REP ${channel} ${property} ${properties[property]}`);
    } else if (this.refuse || value === undefined) {
      this.send('REP ERR');
    } else {
      const toggled = properties[property] === 'ON' ? 'OFF' : 'ON';
      this.change(channel, property, value === 'TOGGLE' ? toggled : value);
    }
  }
}

export const ulxd = () =>
  new FakeReceiver({ MODEL: '{ULXD4D                          }', FW_VER: '{2.7.6.0}' }, [
    {
      CHAN_NAME: '{VIP 1   }',
      METER_RATE: '00000',
      AUDIO_MUTE: 'OFF',
      FREQUENCY: '578350',
      TX_TYPE: 'ULXD2',
      TX_MUTE_STATUS: 'UNKN',
      BATT_BARS: '004',
      BATT_CHARGE: '082',
      BATT_RUN_TIME: '00325',
    },
    {
      CHAN_NAME: '{        }',
      METER_RATE: '00000',
      AUDIO_MUTE: 'ON',
      FREQUENCY: '606025',
      TX_TYPE: 'UNKN',
      TX_MUTE_STATUS: 'UNKN',
      BATT_BARS: '255',
      BATT_CHARGE: '255',
      BATT_RUN_TIME: '65535',
    },
  ]);

export const slxd = () =>
  new FakeReceiver({ MODEL: '{SLXD4                           }' }, [
    {
      CHAN_NAME: '{Headset                        }',
      METER_RATE: '00000',
      FREQUENCY: '0578350',
      TX_MODEL: 'SLXD1',
      TX_BATT_BARS: '003',
      TX_BATT_MINS: '65534',
    },
  ]);
