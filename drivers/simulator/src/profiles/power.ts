/**
 * The `power` profile: building power and lighting as Home Assistant exposes them, with entity
 * keys and capabilities as drivers/homeassistant maps each domain (see its entities.ts).
 *
 * - `switch.nx_wing`, `switch.stage_rack`, `switch.amp_rack`, `switch.lobby_tv`: switch
 * - `input_boolean.panel_lock`: switch; dashboards lock while it is on
 * - `light.house`: power, level and colour temperature; `light.balcony`: power and level
 * - `sensor.rack_temperature`: sensor in °C, drifting
 * - `media_player.side_projector`: power and source-select (a projector with on/off and inputs)
 */
import { DriverError, type LocalCommand, type LocalEntityDefinition } from '@enlighten/core';
import { unknownEntity, unsupported, type ProfileFactory } from './shared.ts';

const SWITCHES: [string, string, boolean][] = [
  ['switch.nx_wing', 'NX Wing', true],
  ['switch.stage_rack', 'Stage rack', true],
  ['switch.amp_rack', 'Amp rack', true],
  ['switch.lobby_tv', 'Lobby TV', false],
  // An input_boolean the booth flips to lock the stage panels (Home Assistant maps it to a switch).
  ['input_boolean.panel_lock', 'Panel lock', false],
];
const MIN_KELVIN = 2000;
const MAX_KELVIN = 6500;
const TEMPERATURE_EVERY_MS = 5_000;
const PROJECTOR = 'media_player.side_projector';
const PROJECTOR_SOURCES = ['HDMI 1', 'HDMI 2', 'HDBaseT'];

interface Light {
  name: string;
  on: boolean;
  /** Home Assistant brightness, 1-255, kept while off. */
  brightness: number;
  /** Colour temperature, when the light has one. */
  kelvin?: number;
}

export const powerProfile: ProfileFactory = (env) => {
  const { ctx } = env;
  const switches = new Map(SWITCHES.map(([key, , on]) => [key, on]));
  const lights = new Map<string, Light>([
    ['light.house', { name: 'House lights', on: true, brightness: 204, kelvin: 3000 }],
    ['light.balcony', { name: 'Balcony lights', on: false, brightness: 128 }],
  ]);
  let temperature = 24.0;
  let projectorOn = false;
  let projectorSource = 'HDMI 1';

  const publishLight = (key: string) => {
    const light = lights.get(key)!;
    ctx.updateState(key, 'power', { state: light.on ? 'on' : 'off' });
    ctx.updateState(key, 'level', { value: light.on ? light.brightness / 255 : 0 });
    if (light.kelvin !== undefined) {
      // Home Assistant reports no colour mode for a light that is off.
      ctx.updateState(
        key,
        'color',
        light.on ? { mode: 'temperature', kelvin: light.kelvin } : { mode: null },
      );
    }
  };

  const publishProjector = () => {
    ctx.updateState(PROJECTOR, 'power', { state: projectorOn ? 'on' : 'off' });
    // Home Assistant has no current source for a projector that is off.
    ctx.updateState(PROJECTOR, 'source-select', {
      selected: projectorOn ? projectorSource : null,
      options: PROJECTOR_SOURCES.map((s) => ({ id: s, label: s })),
    });
  };

  const drift = () => {
    temperature = Math.min(30, Math.max(21, temperature + (Math.random() - 0.5) * 0.4));
    ctx.updateState('sensor.rack_temperature', 'sensor', {
      value: Math.round(temperature * 10) / 10,
    });
  };

  const lightCommand = (light: Light, command: LocalCommand): (() => void) => {
    switch (command.capability) {
      case 'power': {
        if (command.action === 'set' && command.params.state === 'standby') {
          throw new DriverError('invalid_params', 'A light can only be turned on or off');
        }
        const on = command.action === 'toggle' ? !light.on : command.params.state === 'on';
        return () => {
          light.on = on;
        };
      }
      case 'level': {
        // Home Assistant brightness is a whole number, 0-255; 0 turns the light off.
        const brightness = Math.round(command.params.value * 255);
        return () => {
          if (brightness === 0) light.on = false;
          else {
            light.on = true;
            light.brightness = brightness;
          }
        };
      }
      case 'color': {
        if (light.kelvin === undefined) throw unsupported(command);
        if (command.action !== 'setTemperature') {
          throw new DriverError('invalid_params', `${light.name} only take colour temperature`);
        }
        const { kelvin } = command.params;
        if (kelvin < MIN_KELVIN || kelvin > MAX_KELVIN) {
          throw new DriverError(
            'invalid_params',
            `Must be between ${MIN_KELVIN} and ${MAX_KELVIN} K`,
          );
        }
        return () => {
          light.on = true;
          light.kelvin = Math.round(kelvin);
        };
      }
      default:
        throw unsupported(command);
    }
  };

  return {
    start() {
      const entities: LocalEntityDefinition[] = [
        ...SWITCHES.map(([key, name]) => ({ key, name, capabilities: { switch: {} } })),
        {
          key: 'light.house',
          name: 'House lights',
          capabilities: {
            power: {},
            level: {},
            color: { modes: ['temperature'], minKelvin: MIN_KELVIN, maxKelvin: MAX_KELVIN },
          },
        },
        { key: 'light.balcony', name: 'Balcony lights', capabilities: { power: {}, level: {} } },
        {
          key: 'sensor.rack_temperature',
          name: 'Rack temperature',
          capabilities: { sensor: { unit: '°C', deviceClass: 'temperature' } },
        },
        {
          key: PROJECTOR,
          name: 'Side projector',
          capabilities: { power: {}, 'source-select': {} },
        },
      ];
      ctx.setEntities(entities);
      for (const [key, on] of switches) ctx.updateState(key, 'switch', { on });
      for (const key of lights.keys()) publishLight(key);
      drift();
      publishProjector();
      env.every(drift, TEMPERATURE_EVERY_MS);
      ctx.log('info', 'Simulating Home Assistant power and lighting');
    },

    handleCommand(command) {
      const { entity } = command;

      if (switches.has(entity)) {
        if (command.capability !== 'switch') throw unsupported(command);
        const on = command.action === 'toggle' ? !switches.get(entity) : command.params.on;
        env.later(() => {
          switches.set(entity, on);
          ctx.updateState(entity, 'switch', { on });
        });
        return;
      }

      const light = lights.get(entity);
      if (light) {
        const apply = lightCommand(light, command);
        env.later(() => {
          apply();
          publishLight(entity);
        });
        return;
      }

      if (entity === PROJECTOR) {
        switch (command.capability) {
          case 'power': {
            if (command.action === 'set' && command.params.state === 'standby') {
              throw new DriverError('invalid_params', 'The projector can only be turned on or off');
            }
            const on = command.action === 'toggle' ? !projectorOn : command.params.state === 'on';
            env.later(() => {
              projectorOn = on;
              publishProjector();
            });
            return;
          }
          case 'source-select': {
            const option = command.params.option;
            if (!PROJECTOR_SOURCES.includes(option)) {
              throw new DriverError('invalid_params', `No source "${option}"`);
            }
            env.later(() => {
              projectorSource = option;
              publishProjector();
            });
            return;
          }
          default:
            throw unsupported(command);
        }
      }

      if (entity === 'sensor.rack_temperature') throw unsupported(command);
      throw unknownEntity(entity);
    },
  };
};
