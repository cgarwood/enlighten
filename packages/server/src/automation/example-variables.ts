/**
 * The variables the example dashboards and automations use (examples/dashboards). Demo mode
 * (`pnpm dev`) adds any that are missing, by id, along with the simulated devices.
 */
import type { VariableDefinitionInput } from '@enlighten/core';

export const EXAMPLE_VARIABLES: VariableDefinitionInput[] = [
  // For panels to lock by, under Admin › Panels.
  { id: 'panels_locked', name: 'Stage panels locked', type: 'boolean' },
  { id: 'walk_in_music', name: 'Walk-in music', type: 'boolean', initial: true },
  {
    id: 'service_type',
    name: 'Service type',
    type: 'choice',
    options: ['Sunday', 'Youth', 'Special event'],
    change: 'technicians',
  },
  {
    id: 'attendance',
    name: 'Attendance',
    type: 'number',
    min: 0,
    max: 2000,
    step: 1,
    mode: 'stepper',
  },
  { id: 'stage_note', name: 'Note for the stage', type: 'text', maxLength: 120 },
  { id: 'next_service', name: 'Next service', type: 'datetime', hasDate: true, hasTime: true },
];
