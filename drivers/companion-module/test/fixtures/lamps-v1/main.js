const { InstanceBase, runEntrypoint } = require('@companion-module/base-v1');
const { lamps } = require('../lamps.cjs');

class Lamps extends lamps(InstanceBase) {
  variables = (names) => names.map(([variableId, name]) => ({ variableId, name }));
}
runEntrypoint(Lamps, []);
