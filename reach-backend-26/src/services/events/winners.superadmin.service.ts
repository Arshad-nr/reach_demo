import { eq, and, inArray, asc, sql } from "drizzle-orm";

import { db } from "../../db/index";
import {
  events,
  users,
  winners,
  r2Participation,
  eventParticipation,
  winnersGarbage,
} from "../../db/schema";

import { throwError, handleDbError } from "../../utils/serviceError";

interface R2TeamMember {
  user_id: number;
  csea_code: string | null;
  full_name: string;
}

const resolvedTeamNoExpr = sql<number | null>`COALESCE(${r2Participation.team_no}, ${eventParticipation.team_no})`;

function assertSuperAdmin(
  adminId: number | undefined,
  privileged: boolean,
): asserts adminId is number {
  if (!adminId) throwError("Admin ID is required", 401);
  if (!privileged) throwError("Superadmin access required", 403);
}

/**
 * Verify an event exists and return its ID and name.
 */
async function getVerifiedEvent(eventId: number) {
  const [event] = await db
    .select({
      event_id: events.event_id,
      event_name: events.event_name,
    })
    .from(events)
    .where(eq(events.event_id, eventId))
    .limit(1);

  if (!event) {
    throwError("Event not found", 404);
  }

  return event;
}

/**
 * Verify that the given team_no exists in Round 2 (r2Participation) for the event
 * and return all team members.
 */
async function getVerifiedR2TeamMembers(
  eventId: number,
  teamNo: number,
): Promise<R2TeamMember[]> {
  const members = await db
    .select({
      user_id: r2Participation.user_id,
      csea_code: users.csea_code,
      full_name: users.full_name,
    })
    .from(r2Participation)
    .innerJoin(users, eq(r2Participation.user_id, users.user_id))
    .where(
      and(
        eq(r2Participation.event_id, eventId),
        eq(r2Participation.team_no, teamNo),
      ),
    );

  if (members.length === 0) {
    throwError(
      `No Round 2 participants found for team ${teamNo} in this event`,
      404,
    );
  }

  return members;
}

/**
 * Add all members of a Round 2 team to the winners table with the given position.
 * Verifies both the event and the team's presence in r2Participation first.
 */
async function addWinnerTeam(
  eventId: number,
  teamNo: number,
  position: number,
  adminId: number | undefined,
  privileged: boolean,
) {
  assertSuperAdmin(adminId, privileged);
  const event = await getVerifiedEvent(eventId);
  const r2Members = await getVerifiedR2TeamMembers(event.event_id, teamNo);
  const memberUserIds = r2Members.map((member) => member.user_id);

  const existingWinners = await db
    .select({ user_id: winners.user_id })
    .from(winners)
    .where(
      and(
        eq(winners.event_id, event.event_id),
        inArray(winners.user_id, memberUserIds),
      ),
    );

  if (existingWinners.length > 0) {
    throwError(
      `Team ${teamNo} (or one of its members) is already recorded as a winner for this event`,
      409,
    );
  }

  const now = new Date();
  const rows = r2Members.map((member) => ({
    event_id: event.event_id,
    user_id: member.user_id,
    position,
    awarded_at: now,
    awarded_by_admin_id: adminId,
  }));

  try {
    await db.insert(winners).values(rows);
  } catch (error) {
    handleDbError(error);
  }

  return {
    event,
    team_no: teamNo,
    position,
    awarded_at: now,
    winners: r2Members.map((member) => ({
      csea_code: member.csea_code,
      full_name: member.full_name,
    })),
  };
}

/**
 * Remove a winning team from the winners table for the given event and team_no.
 * Verifies the team exists in r2Participation before deleting matching winner rows.
 */
async function removeWinnerTeam(
  eventId: number,
  teamNo: number,
  adminId: number | undefined,
  privileged: boolean,
) {
  assertSuperAdmin(adminId, privileged);
  const event = await getVerifiedEvent(eventId);
  const r2Members = await getVerifiedR2TeamMembers(event.event_id, teamNo);
  const memberUserIds = r2Members.map((member) => member.user_id);

  let deletedRows: Array<{
    event_id: number;
    user_id: number;
    position: number;
  }> = [];
  try {
    deletedRows = await db.transaction(async (tx) => {
      const rows = await tx
        .delete(winners)
        .where(
          and(
            eq(winners.event_id, event.event_id),
            inArray(winners.user_id, memberUserIds),
          ),
        )
        .returning({
          event_id: winners.event_id,
          user_id: winners.user_id,
          position: winners.position,
        });

      if (rows.length > 0) {
        const now = new Date();
        await tx.insert(winnersGarbage).values(
          rows.map((row) => ({
            ...row,
            deleted_by_admin_id: adminId,
            deleted_at: now,
          })),
        );
      }

      return rows;
    });
  } catch (error) {
    handleDbError(error);
  }

  if (deletedRows.length === 0) {
    throwError(
      `No winner record found for team ${teamNo} in this event`,
      404,
    );
  }

  const deletedUserIds = new Set(deletedRows.map((row) => row.user_id));
  const removedMembers = r2Members.filter((member) =>
    deletedUserIds.has(member.user_id),
  );

  return {
    event,
    team_no: teamNo,
    removed: removedMembers.map((member) => ({
      csea_code: member.csea_code,
      full_name: member.full_name,
    })),
  };
}

/**
 * List all winners for a specific event, enriched with user details and team_no.
 */
async function getEventWinners(
  eventId: number,
  adminId: number | undefined,
  privileged: boolean,
) {
  assertSuperAdmin(adminId, privileged);
  const event = await getVerifiedEvent(eventId);

  const rows = await db
    .select({
      csea_code: users.csea_code,
      register_number: users.register_number,
      full_name: users.full_name,
      email: users.email,
      phone: users.phone,
      college: users.college,
      department: users.department,
      year: users.year,
      team_no: resolvedTeamNoExpr,
      position: winners.position,
      awarded_at: winners.awarded_at,
    })
    .from(winners)
    .innerJoin(users, eq(winners.user_id, users.user_id))
    .leftJoin(
      r2Participation,
      and(
        eq(winners.event_id, r2Participation.event_id),
        eq(winners.user_id, r2Participation.user_id),
      ),
    )
    .leftJoin(
      eventParticipation,
      and(
        eq(winners.event_id, eventParticipation.event_id),
        eq(winners.user_id, eventParticipation.user_id),
      ),
    )
    .where(eq(winners.event_id, event.event_id))
    .orderBy(
      asc(winners.position),
      asc(resolvedTeamNoExpr),
      asc(users.full_name),
    );

  return {
    event,
    winners: rows,
  };
}

/**
 * List all winners across all events, enriched with event, user, and team_no details.
 */
async function getAllWinners(
  adminId: number | undefined,
  privileged: boolean,
) {
  assertSuperAdmin(adminId, privileged);
  const rows = await db
    .select({
      event_id: events.event_id,
      event_name: events.event_name,
      team_no: resolvedTeamNoExpr,
      position: winners.position,
      csea_code: users.csea_code,
      register_number: users.register_number,
      full_name: users.full_name,
      email: users.email,
      phone: users.phone,
      college: users.college,
      department: users.department,
      year: users.year,
      awarded_at: winners.awarded_at,
    })
    .from(winners)
    .innerJoin(events, eq(winners.event_id, events.event_id))
    .innerJoin(users, eq(winners.user_id, users.user_id))
    .leftJoin(
      r2Participation,
      and(
        eq(winners.event_id, r2Participation.event_id),
        eq(winners.user_id, r2Participation.user_id),
      ),
    )
    .leftJoin(
      eventParticipation,
      and(
        eq(winners.event_id, eventParticipation.event_id),
        eq(winners.user_id, eventParticipation.user_id),
      ),
    )
    .orderBy(
      asc(events.event_id),
      asc(winners.position),
      asc(resolvedTeamNoExpr),
      asc(users.full_name),
    );

  return rows;
}

export default {
  addWinnerTeam,
  removeWinnerTeam,
  getEventWinners,
  getAllWinners,
};
