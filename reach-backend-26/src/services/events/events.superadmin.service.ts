import { eq, sql, inArray, and } from "drizzle-orm";

import { db } from "../../db/index";

import { r2Garbage, r2Participation, users, admins, events, adminAccess, eventParticipation, winners } from "../../db/schema";

import { throwError, handleDbError } from "../../utils/serviceError";

/**
 * Verify the requesting admin is a superadmin (privileged = true).
 * Throws 403 if not.
 *
 * @param adminId    - Admin ID from decoded JWT
 * @param privileged - privileged flag from decoded JWT
 */
function assertSuperAdmin(
  adminId: number | undefined,
  privileged: boolean | undefined,
): asserts adminId is number {
  if (!adminId) throwError("Admin ID is required", 401);
  if (!privileged) throwError("Superadmin access required", 403);
}

/**
 * Return all admins assigned to a given event,
 * along with their access metadata.
 *
 * @param eventId    - Event ID from URL param
 * @param adminId    - Admin ID from decoded JWT
 * @param privileged - privileged flag from decoded JWT
 */
async function getEventAdmins(
  eventId: number | string,
  adminId: number | undefined,
  privileged: boolean | undefined,
) {
  assertSuperAdmin(adminId, privileged);

  const parsedId = Number(eventId);
  if (!parsedId) throwError("Event ID is required", 400);

  // Verify event exists
  const [event] = await db
    .select({ event_id: events.event_id, event_name: events.event_name })
    .from(events)
    .where(eq(events.event_id, parsedId))
    .limit(1);

  if (!event) throwError("Event not found", 404);

  // Fetch all assigned admins joined with their profile
  const rows = await db
    .select({
      admin_id: admins.admin_id,
      name: admins.name,
      email: admins.email,
      position: admins.position,
      domain: admins.domain,
      privileged: admins.privileged,
      access_granted_by: adminAccess.access_granted_by,
      access_granted_at: adminAccess.access_granted_at,
    })
    .from(adminAccess)
    .innerJoin(admins, eq(adminAccess.admin_id, admins.admin_id))
    .where(eq(adminAccess.event_id, parsedId));

  return {
    event,
    count: rows.length,
    admins: rows,
  };
}

/**
 * Assign an admin to an event.
 * Prevents duplicate assignments via the unique constraint on (admin_id, event_id).
 *
 * @param eventId       - Event ID from URL param
 * @param targetAdminId - Admin ID from request body
 * @param grantedBy     - Superadmin ID from decoded JWT
 * @param privileged    - privileged flag from decoded JWT
 */
async function assignAdmin(
  eventId: number | string,
  targetAdminId: number | string,
  grantedBy: number | undefined,
  privileged: boolean | undefined,
) {
  assertSuperAdmin(grantedBy, privileged);

  const parsedEventId = Number(eventId);
  const parsedAdminId = Number(targetAdminId);

  if (!parsedEventId) throwError("Event ID is required", 400);
  if (!parsedAdminId) throwError("Admin ID must be a positive integer", 400);

  // Verify event exists
  const [event] = await db
    .select({ event_id: events.event_id, event_name: events.event_name })
    .from(events)
    .where(eq(events.event_id, parsedEventId))
    .limit(1);

  if (!event) throwError("Event not found", 404);

  // Verify target admin exists
  const [targetAdmin] = await db
    .select({
      admin_id: admins.admin_id,
      name: admins.name,
      email: admins.email,
      position: admins.position,
    })
    .from(admins)
    .where(eq(admins.admin_id, parsedAdminId))
    .limit(1);

  if (!targetAdmin) throwError("Admin not found", 404);

  const now = new Date();

  try {
    await db.insert(adminAccess).values({
      admin_id: parsedAdminId,
      event_id: parsedEventId,
      access_granted_by: grantedBy,
      access_granted_at: now,
    });
  } catch (error) {
    handleDbError(error);
  }

  return {
    event,
    assigned_admin: targetAdmin,
    access_granted_by: grantedBy,
    access_granted_at: now,
  };
}

/**
 * Remove an admin's access from an event.
 *
 * @param eventId       - Event ID from URL param
 * @param targetAdminId - Admin ID from request body
 * @param adminId       - Superadmin ID from decoded JWT
 * @param privileged    - privileged flag from decoded JWT
 */
async function removeAdmin(
  eventId: number | string,
  targetAdminId: number | string,
  adminId: number | undefined,
  privileged: boolean | undefined,
) {
  assertSuperAdmin(adminId, privileged);

  const parsedEventId = Number(eventId);
  const parsedAdminId = Number(targetAdminId);

  if (!parsedEventId) throwError("Event ID is required", 400);
  if (!parsedAdminId) throwError("Admin ID must be a positive integer", 400);

  // Verify event exists
  const [event] = await db
    .select({ event_id: events.event_id, event_name: events.event_name })
    .from(events)
    .where(eq(events.event_id, parsedEventId))
    .limit(1);

  if (!event) throwError("Event not found", 404);

  // Verify the admin is actually assigned to this event
  const [existing] = await db
    .select()
    .from(adminAccess)
    .where(
      and(
        eq(adminAccess.admin_id, parsedAdminId),
        eq(adminAccess.event_id, parsedEventId),
      ),
    )
    .limit(1);

  if (!existing) throwError("This admin is not assigned to this event", 404);

  await db
    .delete(adminAccess)
    .where(
      and(
        eq(adminAccess.admin_id, parsedAdminId),
        eq(adminAccess.event_id, parsedEventId),
      ),
    );

  return {
    event,
    removed_admin_id: parsedAdminId,
  };
}

/**
 * Return all system administrators in the database.
 * Superadmin only (privileged = true).
 *
 * @param adminId    - Admin ID from decoded JWT
 * @param privileged - privileged flag from decoded JWT
 */
async function getAllSystemAdmins(
  adminId: number | undefined,
  privileged: boolean | undefined,
) {
  assertSuperAdmin(adminId, privileged);

  const rows = await db
    .select({
      admin_id: admins.admin_id,
      name: admins.name,
      email: admins.email,
      position: admins.position,
      domain: admins.domain,
      privileged: admins.privileged,
    })
    .from(admins);

  return rows;
}

/**
 * Return comprehensive statistics for all events:
 * - Summary: total events, total participations, total teams, total unique users, total rounds, tech vs non-tech breakdowns
 * - Demographics: registered user gender distribution and top five departments
 * - Event-wise stats: participation count, team count, rounds count, admin count, winner count, round details
 * - Round-wise stats: round count breakdown, distribution, venue breakdown
 *
 * Superadmin only (privileged = true).
 *
 * @param adminId    - Admin ID from decoded JWT
 * @param privileged - privileged flag from decoded JWT
 */
async function getSuperAdminStats(
  adminId: number | undefined,
  privileged: boolean | undefined,
) {
  assertSuperAdmin(adminId, privileged);

  // 1. Fetch summary metrics
  const summaryResult = await db.execute<{
    total_events: string;
    total_participations: string;
    total_unique_participants: string;
    total_users_registered: string;
    total_teams: string;
    total_rounds: string;
  }>(sql`
    SELECT 
      (SELECT COUNT(*)::int FROM events) AS total_events,
      (SELECT COUNT(*)::int FROM event_participation) AS total_participations,
      (SELECT COUNT(DISTINCT user_id)::int FROM event_participation) AS total_unique_participants,
      (SELECT COUNT(*)::int FROM users) AS total_users_registered,
      (SELECT COUNT(DISTINCT team_no)::int FROM event_participation) AS total_teams,
      (SELECT COUNT(*)::int FROM round) AS total_rounds;
  `);

  const summaryRow = summaryResult.rows[0] || {
    total_events: "0",
    total_participations: "0",
    total_unique_participants: "0",
    total_users_registered: "0",
    total_teams: "0",
    total_rounds: "0",
  };

  // 2. Fetch demographics across all registered users.
  const [genderResult, departmentResult] = await Promise.all([
    db.execute<{
      gender: string;
      count: number | string;
    }>(sql`
      SELECT COALESCE(gender::text, 'Not specified') AS gender, COUNT(*)::int AS count
      FROM users
      GROUP BY gender
      ORDER BY gender ASC NULLS LAST;
    `),
    db.execute<{
      department: string;
      count: number | string;
    }>(sql`
      SELECT department, COUNT(*)::int AS count
      FROM users
      GROUP BY department
      ORDER BY COUNT(*) DESC, department ASC
      LIMIT 5;
    `),
  ]);

  // 3. Fetch event-wise statistics
  const eventsResult = await db.execute<{
    event_id: string;
    event_name: string;
    event_type: string;
    description: string | null;
    max_team_size: number | null;
    prize: number | null;
    participation_count: string;
    team_count: string;
    rounds_count: string;
    admin_count: string;
    winner_count: string;
  }>(sql`
    SELECT 
      e.event_id,
      e.event_name,
      e.event_type,
      e.description,
      e.max_team_size,
      e.prize,
      COALESCE(p.participation_count, 0)::int AS participation_count,
      COALESCE(p.team_count, 0)::int AS team_count,
      COALESCE(r.rounds_count, 0)::int AS rounds_count,
      COALESCE(a.admin_count, 0)::int AS admin_count,
      COALESCE(w.winner_count, 0)::int AS winner_count
    FROM events e
    LEFT JOIN (
      SELECT event_id, COUNT(*)::int AS participation_count, COUNT(DISTINCT team_no)::int AS team_count
      FROM event_participation
      GROUP BY event_id
    ) p ON e.event_id = p.event_id
    LEFT JOIN (
      SELECT event_id, COUNT(*)::int AS rounds_count
      FROM round
      GROUP BY event_id
    ) r ON e.event_id = r.event_id
    LEFT JOIN (
      SELECT event_id, COUNT(*)::int AS admin_count
      FROM admin_access
      GROUP BY event_id
    ) a ON e.event_id = a.event_id
    LEFT JOIN (
      SELECT event_id, COUNT(*)::int AS winner_count
      FROM winners
      GROUP BY event_id
    ) w ON e.event_id = w.event_id
    ORDER BY e.event_id ASC;
  `);

  // 3. Fetch all rounds
  const roundsResult = await db.execute<{
    event_id: string;
    round_num: number;
    date: string | null;
    start_time: string | null;
    end_time: string | null;
    venue: string | null;
  }>(sql`
    SELECT event_id, round_num, date, start_time, end_time, venue
    FROM round
    ORDER BY event_id, round_num ASC;
  `);

  // Map rounds to each event
  const roundsByEvent = new Map<number, Array<{
    round_num: number;
    date: string | null;
    start_time: string | null;
    end_time: string | null;
    venue: string | null;
  }>>();

  const venueMap = new Map<string, number>();

  for (const r of roundsResult.rows) {
    const eid = Number(r.event_id);
    if (!roundsByEvent.has(eid)) {
      roundsByEvent.set(eid, []);
    }
    roundsByEvent.get(eid)!.push({
      round_num: r.round_num,
      date: r.date,
      start_time: r.start_time,
      end_time: r.end_time,
      venue: r.venue,
    });

    if (r.venue) {
      const v = r.venue.trim();
      venueMap.set(v, (venueMap.get(v) || 0) + 1);
    }
  }

  // Calculate Tech vs Non-Tech summary & rounds breakdown
  let techEventsCount = 0;
  let nonTechEventsCount = 0;
  let techParticipations = 0;
  let nonTechParticipations = 0;
  let techTeams = 0;
  let nonTechTeams = 0;

  const eventsByRoundCount: Record<string, number> = {};

  const mappedEvents = eventsResult.rows.map((row) => {
    const eid = Number(row.event_id);
    const pCount = Number(row.participation_count) || 0;
    const tCount = Number(row.team_count) || 0;
    const rCount = Number(row.rounds_count) || 0;
    const aCount = Number(row.admin_count) || 0;
    const wCount = Number(row.winner_count) || 0;

    const isTech =
      String(row.event_type || "").toLowerCase().includes("tech") &&
      !String(row.event_type || "").toLowerCase().includes("non");
    if (isTech) {
      techEventsCount++;
      techParticipations += pCount;
      techTeams += tCount;
    } else {
      nonTechEventsCount++;
      nonTechParticipations += pCount;
      nonTechTeams += tCount;
    }

    const roundKey = `${rCount} Round${rCount === 1 ? "" : "s"}`;
    eventsByRoundCount[roundKey] = (eventsByRoundCount[roundKey] || 0) + 1;

    return {
      event_id: eid,
      event_name: row.event_name,
      event_type: row.event_type,
      description: row.description,
      max_team_size: row.max_team_size,
      prize: row.prize,
      participation_count: pCount,
      team_count: tCount,
      rounds_count: rCount,
      admin_count: aCount,
      winner_count: wCount,
      rounds: roundsByEvent.get(eid) || [],
    };
  });

  const venuesList = Array.from(venueMap.entries()).map(([venue, count]) => ({
    venue,
    count,
  }));

  return {
    summary: {
      total_events: Number(summaryRow.total_events) || 0,
      total_participations: Number(summaryRow.total_participations) || 0,
      total_unique_participants: Number(summaryRow.total_unique_participants) || 0,
      total_users_registered: Number(summaryRow.total_users_registered) || 0,
      total_teams: Number(summaryRow.total_teams) || 0,
      total_rounds: Number(summaryRow.total_rounds) || 0,
      tech_events_count: techEventsCount,
      non_tech_events_count: nonTechEventsCount,
      tech_participations: techParticipations,
      non_tech_participations: nonTechParticipations,
      tech_teams: techTeams,
      non_tech_teams: nonTechTeams,
    },
    demographics: {
      gender_distribution: genderResult.rows.map((row) => ({
        gender: row.gender,
        count: Number(row.count) || 0,
      })),
      top_departments: departmentResult.rows.map((row) => ({
        department: row.department,
        count: Number(row.count) || 0,
      })),
    },
    round_summary: {
      total_rounds: Number(summaryRow.total_rounds) || 0,
      events_by_round_count: eventsByRoundCount,
      venues: venuesList,
      rounds_per_event: mappedEvents.map((e) => ({
        event_id: e.event_id,
        event_name: e.event_name,
        event_type: e.event_type,
        rounds_count: e.rounds_count,
        rounds: e.rounds,
      })),
    },
    events: mappedEvents,
  };
}


/**
 * Add a team of participants to an event.
 *
 * @param eventId   - Event ID from URL param
 * @param teamNo    - Team number from request body
 * @param adminId   - Admin ID from decoded JWT
 */
async function addR2Participants(
  eventId: number | string,
  teamNo: number | string,
  adminId: number | undefined
) {

  const parsedId = Number(eventId);

  if (!parsedId) throwError("Event ID is required", 400);

  const parsedTeamNo = Number(teamNo);
  if (!parsedTeamNo) throwError("Team number is required", 400);

  if (!adminId) throwError("Admin ID is required", 401);
  // Verify event exists and load max_team_size
  const [event] = await db
    .select({
      event_id: events.event_id,
      event_name: events.event_name,
    })
    .from(events)
    .where(eq(events.event_id, parsedId))
    .limit(1);

  if (!event) throwError("Event not found", 404);

  // check if this logic is okay
  // Validate submitted count against max_team_size
  // const maxTeamSize = event.max_team_size ?? 1;
  // if (cseaCodes.length > maxTeamSize) {
  //   throwError(
  //     `Team size exceeds the maximum allowed (${maxTeamSize}) for this event`,
  //     400,
  //   );
  // }

  // Resolve each csea_code to a user record in a single inArray query
  const exisingParticipants = await db
    .select({
      user_id: r2Participation.user_id
    })
    .from(r2Participation)
    .where(
      and(
        eq(r2Participation.event_id, parsedId),
        eq(r2Participation.team_no, parsedTeamNo)
      )
    );

  if (exisingParticipants.length > 0) {
    throwError(
      `Team number ${parsedTeamNo} already has participants registered for this event`,
      409,
    );
  }
  
  const resolvedParticipants = await db
    .select({
      user_id: eventParticipation.user_id
    })
    .from(eventParticipation)
    .where(
      and(
        eq(eventParticipation.event_id, parsedId),
        eq(eventParticipation.team_no, parsedTeamNo)
      )
    );
    const usersData = await db
    .select({
      csea_code: users.csea_code,
      full_name: users.full_name,
    })
    .from(users)
    .where(inArray(users.user_id, resolvedParticipants.map((p) => p.user_id)));
  // Ensure every requested code was found
  // for (const code of cseaCodes) {
  //   if (!resolvedParticipants.find((u) => u.csea_code === code)) {
  //     throwError(`No user found with CSEA code: ${code}`, 404);
  //   }
  // }

  // Guard against duplicate registrations (by user_id / CSEA code)
  // const existingRows = await db
  //   .select({ user_id: r2Participation.user_id })
  //   .from(r2Participation)
  //   .where(
  //     and(
  //       eq(r2Participation.event_id, parsedId),
  //       inArray(r2Participation.user_id, resolvedParticipants.map((p) => p.user_id)),
  //     ),
  //   );

  // if (existingRows.length > 0) {
  //   const alreadyRegistered = resolvedParticipants
  //     .filter((p) => existingRows.find((r) => r.user_id === p.user_id))
  //     .map((p) => p.csea_code)
  //     .join(", ");
  //   throwError(
  //     `Participant(s) already registered for this event: ${alreadyRegistered}`,
  //     409,
  //   );
  // }

  // Guard against duplicate roll numbers — a student with the same register_number
  // must not appear more than once in an event, even under a different CSEA code
  // const registeredRolls = await db
  //   .select({ register_number: users.register_number })
  //   .from(r2Participation)
  //   .innerJoin(users, eq(eventParticipation.user_id, users.user_id))
  //   .where(eq(eventParticipation.event_id, parsedId));

  // const incomingRolls = resolvedParticipants.map((p) => p.register_number);
  // const rollClashes = incomingRolls.filter((roll) =>
  //   registeredRolls.some((existing) => existing.register_number === roll),
  // );

  // if (rollClashes.length > 0) {
  //   throwError(
  //     `Student(s) with roll number(s) already registered for this event: ${rollClashes.join(", ")}`,
  //     409,
  //   );
  // }

  // Obtain a new team number from the DB sequence
  // const seqResult = await db.execute<{ team_no: string }>(
  //   sql`SELECT nextval('team_no_seq') AS team_no`,
  // );

  
  const now = new Date();
  // const r1Data=await db.
  // select().
  // from(eventParticipation).
  // where(
  //   and(
  //     inArray(eventParticipation.user_id,resolvedParticipants.map((p) => p.user_id)),
  //     eq(eventParticipation.event_id, parsedId)
  //   )
  // );
 // Build and insert participation rows for all team members
  const rows = resolvedParticipants.map((participant) => ({
    event_id: parsedId,
    user_id: participant.user_id,
    team_no: parsedTeamNo,
    created_at: now,
    created_by_admin_id: adminId, 
  }));

  try {
    await db.insert(r2Participation).values(rows);
  } catch (error) {
    handleDbError(error);
  }

  return {
    event: { event_id: event.event_id, event_name: event.event_name },
    team_no: parsedTeamNo,
    added: usersData.map((u) => ({ csea_code: u.csea_code, full_name: u.full_name })),
  };
}
/**
 * Remove an entire team from an event by team_no.
 *
 * Archives all matching rows to round_two_garbage as they are removed
 * from round_two.
 *
 * @param eventId - Event ID from URL param
 * @param teamNo  - Team number from URL param
 * @param adminId - Admin ID from decoded JWT
 */
async function removeR2Team(
  eventId: number | string,
  teamNo: number | string,
  adminId: number | undefined,
) {
  if (!adminId) throwError("Admin ID is required", 401);

  const parsedEventId = Number(eventId);
  const parsedTeamNo = Number(teamNo);

  if (!parsedEventId) throwError("Event ID is required", 400);
  if (!parsedTeamNo) throwError("Team number is required", 400);

  // Verify event exists
  const [event] = await db
    .select({ event_id: events.event_id, event_name: events.event_name })
    .from(events)
    .where(eq(events.event_id, parsedEventId))
    .limit(1);

  if (!event) throwError("Event not found", 404);

  let deletedRows: Array<{
    event_id: number;
    user_id: number;
    team_no: number | null;
  }> = [];
  try {
    deletedRows = await db.transaction(async (tx) => {
      const rows = await tx
        .delete(r2Participation)
        .where(
          and(
            eq(r2Participation.event_id, parsedEventId),
            eq(r2Participation.team_no, parsedTeamNo),
          ),
        )
        .returning({
          event_id: r2Participation.event_id,
          user_id: r2Participation.user_id,
          team_no: r2Participation.team_no,
        });

      if (rows.length > 0) {
        const now = new Date();
        await tx.insert(r2Garbage).values(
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
    throwError(`No team with team number ${parsedTeamNo} found for this event`, 404);
  }

  const teamUserIds = deletedRows.map((row) => row.user_id);

  // Fetch user details for the response
  const removedUsers = await db
    .select({ user_id: users.user_id, csea_code: users.csea_code, full_name: users.full_name })
    .from(users)
    .where(inArray(users.user_id, teamUserIds));

  return {
    event: { event_id: event.event_id, event_name: event.event_name },
    team_no: parsedTeamNo,
    removed: removedUsers.map((u) => ({ csea_code: u.csea_code, full_name: u.full_name })),
  };
}
export default {
  getEventAdmins,
  getAllSystemAdmins,
  assignAdmin,
  removeAdmin,
  getSuperAdminStats,
  addR2Participants,
  removeR2Team
};


