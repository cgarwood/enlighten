/** Finding a device type: by category, and by what people call it. */
import { DriverCategories, type DriverCategory, type DriverManifest } from '@enlighten/core';

export type DriverGroup = DriverCategory | 'other';

export const DRIVER_GROUPS: { id: DriverGroup; label: string }[] = [
  ...(Object.entries(DriverCategories) as [DriverCategory, string][]).map(([id, label]) => ({
    id,
    label,
  })),
  { id: 'other', label: 'Other' },
];

/** The groups a driver is listed in. */
export function groupsOf(driver: DriverManifest): DriverGroup[] {
  const known = (driver.categories ?? []).filter((c) => Object.hasOwn(DriverCategories, c));
  return known.length ? known : ['other'];
}

/** "ULX-D" and "ulxd" are the same. */
const plain = (text: string) => text.toLowerCase().replaceAll('-', '');

/**
 * The drivers that have every word of the search somewhere, by name; those that have them in their
 * name come first, and those that only mention them in the description last.
 */
export function searchDrivers(drivers: DriverManifest[], search: string): DriverManifest[] {
  const words = plain(search).split(/\s+/).filter(Boolean);
  const rank = (d: DriverManifest) => {
    const labels = groupsOf(d).map((g) => DRIVER_GROUPS.find((x) => x.id === g)!.label);
    let text = '';
    return [
      d.name,
      [d.manufacturer, ...(d.keywords ?? []), ...labels].join(' '),
      d.description ?? '',
    ].findIndex((more) => {
      text += ` ${plain(more)}`;
      return words.every((w) => text.includes(w));
    });
  };
  return drivers
    .map((driver) => ({ driver, rank: rank(driver) }))
    .filter((r) => r.rank !== -1)
    .sort((a, b) => a.rank - b.rank || a.driver.name.localeCompare(b.driver.name))
    .map((r) => r.driver);
}
