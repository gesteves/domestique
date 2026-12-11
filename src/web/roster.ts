import type { Invite, Member } from '../users/directory.js';

/**
 * Where an athlete stands:
 * - `owner`: runs the server, needs no invite;
 * - `joined`: invited and signed in;
 * - `invited`: invited, hasn't signed in yet;
 * - `no_access`: signed in once, but their invite was withdrawn.
 */
export type RosterStatus = 'owner' | 'joined' | 'invited' | 'no_access';

/** One row of the admin page's athlete list. */
export interface RosterEntry {
  athleteId: string;
  /** Their Intervals.icu name, once they've signed in. */
  name: string | null;
  note: string | null;
  status: RosterStatus;
  /** When they joined, or for `invited`, when they were invited. */
  since: Date;
}

const ORDER: Record<RosterStatus, number> = { owner: 0, joined: 1, invited: 2, no_access: 3 };

/** Merge signed-in athletes and invites into one list: owner, joined, invited, then those without access. */
export function buildRoster(members: Member[], invites: Invite[]): RosterEntry[] {
  const invitesById = new Map(invites.map((invite) => [invite.athleteId, invite]));
  const entries: RosterEntry[] = members.map((member) => {
    const invite = invitesById.get(member.athleteId);
    invitesById.delete(member.athleteId);
    return {
      athleteId: member.athleteId,
      name: member.name,
      note: invite?.note ?? null,
      status: member.isOwner ? 'owner' : invite ? 'joined' : 'no_access',
      since: member.joinedAt,
    };
  });
  for (const invite of invitesById.values()) {
    entries.push({ athleteId: invite.athleteId, name: null, note: invite.note, status: 'invited', since: invite.createdAt });
  }
  return entries.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.since.getTime() - b.since.getTime());
}
