import { InstanceBase } from '@companion-module/base';
import shared from '../lamps.cjs';

export default class Lamps extends shared.lamps(InstanceBase) {
  variables = (names) => Object.fromEntries(names.map(([id, name]) => [id, { name }]));
}
export const UpgradeScripts = [];
