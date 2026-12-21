import { atemProfile } from './atem.ts';
import { basicProfile } from './basic.ts';
import { dliveProfile } from './dlive.ts';
import { musicProfile } from './music.ts';
import { onyxProfile } from './onyx.ts';
import { powerProfile } from './power.ts';
import { propresenterProfile } from './propresenter.ts';
import { rokuProfile } from './roku.ts';
import type { ProfileFactory } from './shared.ts';
import { videohubProfile } from './videohub.ts';
import { wirelessProfile } from './wireless.ts';

/** Every profile, by the id stored in the device's `profile` config. */
export const PROFILES = {
  basic: basicProfile,
  dlive: dliveProfile,
  onyx: onyxProfile,
  propresenter: propresenterProfile,
  atem: atemProfile,
  videohub: videohubProfile,
  wireless: wirelessProfile,
  music: musicProfile,
  power: powerProfile,
  roku: rokuProfile,
} satisfies Record<string, ProfileFactory>;

export type ProfileId = keyof typeof PROFILES;

export function isProfileId(value: unknown): value is ProfileId {
  return typeof value === 'string' && Object.hasOwn(PROFILES, value);
}
