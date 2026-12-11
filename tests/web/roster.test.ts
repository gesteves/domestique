import { describe, it, expect } from 'vitest';
import { buildRoster } from '../../src/web/roster.js';

const day = (d: number) => new Date(Date.UTC(2026, 11, d));

describe('buildRoster', () => {
  it('lists the owner, joined, invited, then athletes without access', () => {
    const roster = buildRoster(
      [
        { userId: 'u-gone', name: 'Gone', athleteId: 'i4', isOwner: false, joinedAt: day(2) },
        { userId: 'u-owner', name: 'Owner', athleteId: 'i1', isOwner: true, joinedAt: day(1) },
        { userId: 'u-friend', name: 'Friend', athleteId: 'i2', isOwner: false, joinedAt: day(3) },
      ],
      [
        { athleteId: 'i3', note: 'Club mate', createdAt: day(5), joined: false },
        { athleteId: 'i2', note: 'Training partner', createdAt: day(2), joined: true },
      ]
    );

    expect(roster).toEqual([
      { athleteId: 'i1', name: 'Owner', note: null, status: 'owner', since: day(1) },
      { athleteId: 'i2', name: 'Friend', note: 'Training partner', status: 'joined', since: day(3) },
      { athleteId: 'i3', name: null, note: 'Club mate', status: 'invited', since: day(5) },
      { athleteId: 'i4', name: 'Gone', note: null, status: 'no_access', since: day(2) },
    ]);
  });
});
