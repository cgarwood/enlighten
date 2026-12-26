import { describe, expect, it } from 'vitest';
import type { DriverManifest } from '@enlighten/core';
import { groupsOf, searchDrivers } from './driver-search.ts';

const driver = (name: string, more: Partial<DriverManifest> = {}): DriverManifest => ({
  id: name,
  name,
  version: '1',
  configFields: [],
  ...more,
});
const drivers = [
  driver('Wireless receiver', { categories: ['audio'], keywords: ['mic', 'ULX-D'] }),
  driver('Art-Net', { categories: ['lighting', 'protocols'], description: 'Not for a mic.' }),
  driver('Mic preamp', { manufacturer: 'Acme' }),
];
const find = (text: string) => searchDrivers(drivers, text).map((d) => d.name);

describe('device types', () => {
  it('lists all by name without a search', () => {
    expect(find(' ')).toEqual(['Art-Net', 'Mic preamp', 'Wireless receiver']);
  });
  it('puts names first, then keywords, then descriptions', () => {
    expect(find('mic')).toEqual(['Mic preamp', 'Wireless receiver', 'Art-Net']);
  });
  it('needs every word, wherever each is, and takes hyphens or not', () => {
    expect(find('acme mic')).toEqual(['Mic preamp']);
    expect(find('ulxd')).toEqual(['Wireless receiver']);
    expect(find('artnet')).toEqual(['Art-Net']);
    expect(find('lighting')).toEqual(['Art-Net']);
    expect(find('projector')).toEqual([]);
  });
  it('puts a driver without a category it knows under Other', () => {
    expect(groupsOf(drivers[1]!)).toEqual(['lighting', 'protocols']);
    expect(groupsOf(drivers[2]!)).toEqual(['other']);
    expect(groupsOf(driver('Newer', { categories: ['lasers' as never] }))).toEqual(['other']);
  });
});
