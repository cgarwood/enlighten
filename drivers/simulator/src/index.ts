/**
 * The simulator driver: devices that exist only in memory, so Enlighten can be developed,
 * demonstrated and tested without hardware.
 *
 * The `profile` config picks what it pretends to be. `basic` is a small generic set (mixer
 * channels, a switcher, a projector and a countdown). Every other profile mirrors the entity
 * keys, names and capabilities of a real driver (dLive, ONYX, ProPresenter, ATEM, Videohub,
 * Home Assistant power and lighting), or defines the shape of one still to come (wireless
 * receivers, music players), so a dashboard built against a simulated device keeps working when
 * pointed at the real one. Each profile is one file in ./profiles.
 *
 * Every change is confirmed after `latencyMs`, like a real device answering over the network.
 */
import { DriverError, defineDriver, type DriverContext } from '@enlighten/core';
import { manifest } from './manifest.ts';
import { PROFILES, isProfileId, type ProfileId } from './profiles/index.ts';
import { SimEnv, readNumber, type SimProfile } from './profiles/shared.ts';

export { positionToDb } from './profiles/basic.ts';
export { dliveFaderToDb } from './profiles/dlive.ts';

export default defineDriver({
  manifest,
  create(ctx: DriverContext) {
    const env = new SimEnv(ctx);
    // Kept across reconnects, so a simulated device remembers its state like a real one.
    let current: { id: ProfileId; profile: SimProfile } | undefined;

    return {
      async init(config) {
        const id = config.profile ?? 'basic';
        if (!isProfileId(id)) {
          ctx.updateStatus('bad_config', `Unknown simulator profile "${String(id)}"`);
          throw new Error(`Unknown simulator profile "${String(id)}"`);
        }
        env.latencyMs = readNumber(config, 'latencyMs', 150);
        if (config.offline === true) {
          throw new Error('The simulated device is switched off');
        }
        if (current?.id !== id) current = { id, profile: PROFILES[id](env) };
        current.profile.start(config);
      },

      async destroy() {
        env.stop();
      },

      async handleCommand(command) {
        if (!current) throw new DriverError('unavailable', 'The simulator is not running');
        current.profile.handleCommand(command);
      },

      async handleBrowse(request) {
        if (!current?.profile.browse) throw new DriverError('unsupported', 'Nothing to browse');
        return current.profile.browse(request);
      },

      async fetchAsset(path) {
        if (!current?.profile.asset) throw new DriverError('not_found', 'No such asset');
        return current.profile.asset(path);
      },
    };
  },
});
