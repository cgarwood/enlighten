/**
 * Entity ids are namespaced `site/room/device/entity`. The `room` segment names the server (its
 * settings' room id), not the room an admin puts the entity in: one server can hold several
 * rooms (see `Room` in entity.ts), and moving equipment between them never changes an id.
 *
 * Each segment is a lowercase slug. Drivers only ever see the last segment (the entity key);
 * the server adds the site, room and device prefix.
 */
export type EntityId = `${string}/${string}/${string}/${string}`;

export const SEGMENT_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

export function isValidSegment(segment: string): boolean {
  return SEGMENT_PATTERN.test(segment);
}

export interface EntityIdParts {
  site: string;
  room: string;
  device: string;
  entity: string;
}

export function makeEntityId(parts: EntityIdParts): EntityId {
  for (const [name, value] of Object.entries(parts)) {
    if (!isValidSegment(value)) {
      throw new Error(`Invalid ${name} id segment "${value}"`);
    }
  }
  return `${parts.site}/${parts.room}/${parts.device}/${parts.entity}`;
}

export function parseEntityId(id: string): EntityIdParts | null {
  const segments = id.split('/');
  if (segments.length !== 4 || !segments.every(isValidSegment)) return null;
  const [site, room, device, entity] = segments as [string, string, string, string];
  return { site, room, device, entity };
}

export function isEntityId(id: string): id is EntityId {
  return parseEntityId(id) !== null;
}

/** Turn a display name such as "Example Church" into a segment: `example-church`. */
export function slugify(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : 'unnamed';
}
