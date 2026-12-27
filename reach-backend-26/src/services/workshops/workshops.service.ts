import { and, desc, eq, gt, ilike, inArray, lte, ne, or, sql, asc } from "drizzle-orm";
import { db } from "../../db/index";
import {
  admins,
  discountRules,
  orderAttendees,
  orders,
  paymentIntents,
  upiAccounts,
  users,
  workshops,
  type PaymentIntentDraftJson,
} from "../../db/schema";
import { handleDbError } from "../../utils/serviceError";
import type {
  AdminOrdersQueryInput,
  CreatePaymentIntentInput,
  CreateUpiAccountInput,
  CreateWorkshopInput,
  ReconcileCsvInput,
  SubmitOrderInput,
  UpdateOrderStatusInput,
  UpdateUpiAccountInput,
  UpdateWorkshopInput,
} from "../../validators/workshops.validator";
import {
  calculatePricing,
  detectWorkshopOverlaps,
  emptyLoad,
  generatePassCode,
  normalizePhone,
  parseBankCsvRows,
  selectOptimalUpiAccount,
  type DiscountRuleRecord,
  type UpiAccountCandidate,
  type UpiLoadSnapshot,
} from "./workshop.logic";

export const HOLD_DURATION_SECONDS = 7 * 60; // 7 minutes
export const SWITCH_QR_RATE_LIMIT_MAX = 5;
export const SWITCH_QR_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const GRACE_WINDOW_HOURS = 24;

export class WorkshopServiceError extends Error {
  statusCode: number;
  code?: string;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode: number,
    code?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "WorkshopServiceError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

// Per-user in-memory switch-QR throttle (complements Express rate-limiter)
const switchQrHistory = new Map<number, number[]>();

export function checkSwitchQrRateLimit(userId: number, nowMs = Date.now()): boolean {
  const cutoff = nowMs - SWITCH_QR_RATE_LIMIT_WINDOW_MS;
  // Prune stale keys opportunistically so the map cannot grow unboundedly
  if (switchQrHistory.size > 500) {
    for (const [key, timestamps] of switchQrHistory.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) switchQrHistory.delete(key);
      else switchQrHistory.set(key, active);
    }
  }
  const recent = (switchQrHistory.get(userId) || []).filter((ts) => ts > cutoff);
  if (recent.length >= SWITCH_QR_RATE_LIMIT_MAX) {
    switchQrHistory.set(userId, recent);
    return false;
  }
  recent.push(nowMs);
  switchQrHistory.set(userId, recent);
  return true;
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

export function resetSwitchQrRateLimits(): void {
  switchQrHistory.clear();
}

function getPgErrorMeta(err: unknown): { code?: string; constraint?: string } {
  const cause = (err as { cause?: { code?: string; constraint?: string }; code?: string; constraint?: string })
    ?.cause;
  return {
    code: cause?.code ?? (err as { code?: string })?.code,
    constraint: cause?.constraint ?? (err as { constraint?: string })?.constraint,
  };
}

function logWorkshopEvent(
  level: "info" | "warn" | "error",
  event: string,
  meta: Record<string, unknown>,
): void {
  if (process.env.NODE_ENV === "test") return;
  const payload = JSON.stringify({
    scope: "workshops",
    event,
    ts: new Date().toISOString(),
    ...meta,
  });
  if (level === "error") console.error(payload);
  else if (level === "warn") console.warn(payload);
  else console.log(payload);
}

type DbExecutor = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute">;

async function getServerNow(tx: DbExecutor): Promise<Date> {
  const result = await tx.execute(sql`SELECT NOW() AS now`);
  const row = (result.rows?.[0] ?? null) as { now?: Date | string } | null;
  if (row?.now) {
    return row.now instanceof Date ? row.now : new Date(row.now);
  }
  return new Date();
}

async function computeWorkshopOccupiedSeats(
  tx: DbExecutor,
  workshopIds: number[],
  now: Date,
  excludeIntentId?: string,
  excludeUserHoldId?: number,
): Promise<Map<number, { approved_or_pending: number; active_holds: number }>> {
  const map = new Map<number, { approved_or_pending: number; active_holds: number }>();
  for (const id of workshopIds) {
    map.set(id, { approved_or_pending: 0, active_holds: 0 });
  }
  if (workshopIds.length === 0) return map;

  const idsSql = sql.join(
    workshopIds.map((id) => sql`${id}::int`),
    sql`, `,
  );

  // Single CTE query: counts approved/pending seats + live HOLD seats inside Postgres
  const result = await tx.execute(sql`
    WITH target_ids(id) AS (VALUES ${sql.join(
      workshopIds.map((id) => sql`(${id}::int)`),
      sql`, `,
    )}),
    order_counts AS (
      SELECT oa.workshop_id, count(*)::int AS cnt
      FROM order_attendees oa
      INNER JOIN orders o ON o.id = oa.order_id
      WHERE oa.workshop_id IN (${idsSql})
        AND o.status IN ('PENDING', 'APPROVED')
      GROUP BY oa.workshop_id
    ),
    hold_counts AS (
      SELECT (att->>'workshop_id')::int AS workshop_id, count(*)::int AS cnt
      FROM payment_intents pi
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pi.order_draft_json->'attendees', '[]'::jsonb)) AS att
      WHERE pi.state = 'HOLD'
        AND pi.expires_at > ${now}
        ${excludeIntentId ? sql`AND pi.id <> ${excludeIntentId}::uuid` : sql``}
        ${excludeUserHoldId != null ? sql`AND pi.user_id <> ${excludeUserHoldId}::bigint` : sql``}
        AND (att->>'workshop_id') ~ '^[0-9]+$'
        AND (att->>'workshop_id')::int IN (${idsSql})
      GROUP BY (att->>'workshop_id')::int
    )
    SELECT
      t.id AS workshop_id,
      COALESCE(oc.cnt, 0)::int AS approved_or_pending,
      COALESCE(hc.cnt, 0)::int AS active_holds
    FROM target_ids t
    LEFT JOIN order_counts oc ON oc.workshop_id = t.id
    LEFT JOIN hold_counts hc ON hc.workshop_id = t.id
  `);

  for (const raw of result.rows as Array<{
    workshop_id: number;
    approved_or_pending: number;
    active_holds: number;
  }>) {
    map.set(Number(raw.workshop_id), {
      approved_or_pending: Number(raw.approved_or_pending) || 0,
      active_holds: Number(raw.active_holds) || 0,
    });
  }

  return map;
}

async function computeRollingUpiLoad(
  tx: DbExecutor,
  upiCodes: string[],
  now: Date,
  excludeIntentId?: string,
  excludeUserHoldId?: number,
): Promise<Map<string, UpiLoadSnapshot>> {
  const loadMap = new Map<string, UpiLoadSnapshot>();
  for (const code of upiCodes) {
    loadMap.set(code, emptyLoad());
  }
  if (upiCodes.length === 0) return loadMap;

  const windowStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  const orderRows = await tx
    .select({
      upi_code: orders.assigned_upi_code,
      status: orders.status,
      txn_count: sql<number>`count(*)::int`,
      amount_sum: sql<string>`coalesce(sum(${orders.amount_paise}), 0)::bigint`,
    })
    .from(orders)
    .where(
      and(
        inArray(orders.assigned_upi_code, upiCodes),
        inArray(orders.status, ["PENDING", "APPROVED"]),
        gt(orders.created_at, windowStart),
      ),
    )
    .groupBy(orders.assigned_upi_code, orders.status);

  for (const row of orderRows) {
    const snap = loadMap.get(row.upi_code) ?? emptyLoad();
    if (row.status === "APPROVED") {
      snap.approved_24h = Number(row.txn_count) || 0;
      snap.approved_amount_24h_paise = Number(row.amount_sum) || 0;
    } else if (row.status === "PENDING") {
      snap.pending_24h = Number(row.txn_count) || 0;
      snap.pending_amount_24h_paise = Number(row.amount_sum) || 0;
    }
    loadMap.set(row.upi_code, snap);
  }

  const holdWhere = [
    inArray(paymentIntents.assigned_upi_code, upiCodes),
    eq(paymentIntents.state, "HOLD"),
    gt(paymentIntents.expires_at, now),
  ];

  const holdRows = await tx
    .select({
      id: paymentIntents.id,
      user_id: paymentIntents.user_id,
      assigned_upi_code: paymentIntents.assigned_upi_code,
      expected_amount_paise: paymentIntents.expected_amount_paise,
    })
    .from(paymentIntents)
    .where(and(...holdWhere));

  for (const hold of holdRows) {
    if (!hold.assigned_upi_code) continue;
    if (excludeIntentId && hold.id === excludeIntentId) continue;
    if (excludeUserHoldId != null && hold.user_id === excludeUserHoldId) continue;
    const snap = loadMap.get(hold.assigned_upi_code) ?? emptyLoad();
    snap.active_holds += 1;
    snap.active_hold_amount_paise += Number(hold.expected_amount_paise) || 0;
    loadMap.set(hold.assigned_upi_code, snap);
  }

  return loadMap;
}

function normalizeDiscountRuleRow(row: typeof discountRules.$inferSelect): DiscountRuleRecord {
  return {
    id: row.id,
    name: row.name,
    rule_type: row.rule_type,
    min_qty: row.min_qty,
    applicable_workshop_ids: Array.isArray(row.applicable_workshop_ids)
      ? row.applicable_workshop_ids
      : [],
    discount_paise: row.discount_paise,
    fixed_bundle_price_paise: row.fixed_bundle_price_paise,
    is_active: row.is_active,
  };
}

async function getUserRegistrationsMap(userId: number, slugFilter?: string) {
  // Single JOIN query (avoids separate SELECT email, phone FROM users RTT)
  const rows = await db
    .select({
      workshop_id: orderAttendees.workshop_id,
      order_id: orders.id,
      pass_code: orders.pass_code,
      status: orders.status,
      attendee_email: orderAttendees.attendee_email,
      attendee_phone: orderAttendees.attendee_phone,
      created_at: orders.created_at,
      user_email: users.email,
      user_phone: users.phone,
    })
    .from(orderAttendees)
    .innerJoin(orders, eq(orderAttendees.order_id, orders.id))
    .innerJoin(users, eq(orders.user_id, users.user_id))
    .innerJoin(workshops, eq(orderAttendees.workshop_id, workshops.id))
    .where(
      slugFilter
        ? and(
            eq(orders.user_id, userId),
            eq(workshops.slug, slugFilter),
            inArray(orders.status, ["PENDING", "APPROVED"]),
          )
        : and(eq(orders.user_id, userId), inArray(orders.status, ["PENDING", "APPROVED"])),
    );

  const byWorkshop = new Map<
    number,
    Array<{
      order_id: string;
      pass_code: string;
      status: "PENDING" | "APPROVED";
      is_self: boolean;
      created_at: Date;
    }>
  >();

  for (const row of rows) {
    const userEmail = row.user_email?.trim().toLowerCase() ?? "";
    const userPhone = normalizePhone(row.user_phone ?? "");
    const isSelf =
      (userEmail !== "" && row.attendee_email.trim().toLowerCase() === userEmail) ||
      (userPhone !== "" && normalizePhone(row.attendee_phone) === userPhone);
    const list = byWorkshop.get(row.workshop_id) ?? [];
    list.push({
      order_id: row.order_id,
      pass_code: row.pass_code,
      status: row.status as "PENDING" | "APPROVED",
      is_self: isSelf,
      created_at: row.created_at,
    });
    byWorkshop.set(row.workshop_id, list);
  }

  return byWorkshop;
}

// ── 1. PUBLIC READS (ZERO QR/VPA EXPOSURE + 15s ANONYMOUS MICRO-CACHE) ─────

const PUBLIC_CATALOG_CACHE_TTL_MS = 15_000;
type PublicCatalogResult = {
  workshops: Array<Record<string, unknown> & { id: number; slug: string }>;
  discount_rules: DiscountRuleRecord[];
  server_now: string;
};
let publicCatalogCache: { data: PublicCatalogResult; cachedAt: number } | null = null;

export function invalidatePublicWorkshopCache(): void {
  publicCatalogCache = null;
}

export async function listPublicWorkshops(userId?: number) {
  if (
    userId == null &&
    publicCatalogCache &&
    Date.now() - publicCatalogCache.cachedAt < PUBLIC_CATALOG_CACHE_TTL_MS
  ) {
    return publicCatalogCache.data;
  }

  // Single parallel wave: 1 CTE query for workshops + live seats + NOW(), rules, and optional user regs
  const [workshopRes, activeRuleRows, myRegsMap] = await Promise.all([
    db.execute(sql`
      WITH order_counts AS (
        SELECT oa.workshop_id, count(*)::int AS cnt
        FROM order_attendees oa
        INNER JOIN orders o ON o.id = oa.order_id
        WHERE o.status IN ('PENDING', 'APPROVED')
        GROUP BY oa.workshop_id
      ),
      hold_counts AS (
        SELECT (att->>'workshop_id')::int AS workshop_id, count(*)::int AS cnt
        FROM payment_intents pi
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pi.order_draft_json->'attendees', '[]'::jsonb)) AS att
        WHERE pi.state = 'HOLD'
          AND pi.expires_at > NOW()
          AND (att->>'workshop_id') ~ '^[0-9]+$'
        GROUP BY (att->>'workshop_id')::int
      )
      SELECT
        w.id, w.slug, w.title, w.subtitle, w.description, w.format, w.difficulty,
        w.banner_url, w.perks_json, w.syllabus_json, w.prerequisites_json,
        w.speaker_json, w.policies_json, w.coordinators_json,
        w.date::text AS date, w.start_time::text AS start_time, w.end_time::text AS end_time,
        w.venue, w.fee_paise, w.capacity, w.status,
        (COALESCE(oc.cnt, 0) + COALESCE(hc.cnt, 0))::int AS occupied_seats,
        NOW() AS server_now
      FROM workshops w
      LEFT JOIN order_counts oc ON oc.workshop_id = w.id
      LEFT JOIN hold_counts hc ON hc.workshop_id = w.id
      WHERE w.status IN ('OPEN', 'CLOSED')
      ORDER BY w.date ASC, w.start_time ASC, w.id ASC
    `),
    db
      .select()
      .from(discountRules)
      .where(and(eq(discountRules.is_active, true), eq(discountRules.rule_type, "GROUP_SEATS")))
      .orderBy(asc(discountRules.min_qty), asc(discountRules.id)),
    userId != null ? getUserRegistrationsMap(userId) : Promise.resolve(null),
  ]);

  const rows = workshopRes.rows as Array<Record<string, any>>;
  const serverNowRaw = rows[0]?.server_now;
  const serverNowIso =
    serverNowRaw instanceof Date
      ? serverNowRaw.toISOString()
      : serverNowRaw
        ? new Date(serverNowRaw).toISOString()
        : new Date().toISOString();

  const formattedWorkshops = rows.map((ws) => {
    const occupied = Number(ws.occupied_seats) || 0;
    const capacity = Number(ws.capacity) || 0;
    const availableSeats = Math.max(0, capacity - occupied);
    const regs = myRegsMap?.get(Number(ws.id)) ?? [];
    const selfReg = regs.find((r) => r.is_self) ?? regs[0] ?? null;
    const { server_now: _sn, occupied_seats: _occ, ...rest } = ws;

    return {
      ...rest,
      id: Number(ws.id),
      fee_paise: Number(ws.fee_paise),
      capacity,
      occupied_seats: occupied,
      available_seats: availableSeats,
      is_sold_out: ws.status === "CLOSED" || availableSeats <= 0,
      my_registration: selfReg
        ? {
            order_id: selfReg.order_id,
            pass_code: selfReg.pass_code,
            status: selfReg.status,
            is_self: selfReg.is_self,
            count: regs.length,
          }
        : null,
    };
  });

  const result = {
    workshops: formattedWorkshops,
    discount_rules: activeRuleRows.map(normalizeDiscountRuleRow),
    server_now: serverNowIso,
  };

  if (userId == null) {
    publicCatalogCache = { data: result as unknown as PublicCatalogResult, cachedAt: Date.now() };
  }

  return result;
}

export async function getPublicWorkshopBySlug(slug: string, userId?: number) {
  const cleanSlug = String(slug || "").trim().toLowerCase();
  if (!cleanSlug) {
    throw new WorkshopServiceError("Workshop slug is required", 400, "INVALID_SLUG");
  }

  // Anonymous hit can reuse the warm 15s catalog cache with zero extra DB RTT
  if (
    userId == null &&
    publicCatalogCache &&
    Date.now() - publicCatalogCache.cachedAt < PUBLIC_CATALOG_CACHE_TTL_MS
  ) {
    const found = publicCatalogCache.data.workshops.find((w) => w.slug === cleanSlug);
    if (found) {
      return {
        workshop: found,
        discount_rules: publicCatalogCache.data.discount_rules,
        server_now: publicCatalogCache.data.server_now,
      };
    }
  }

  // Single parallel wave: workshop + live seat counts + NOW(), rules, and optional slug-scoped user regs
  const [wsRes, activeRuleRows, myRegsMap] = await Promise.all([
    db.execute(sql`
      SELECT
        w.id, w.slug, w.title, w.subtitle, w.description, w.format, w.difficulty,
        w.banner_url, w.perks_json, w.syllabus_json, w.prerequisites_json,
        w.speaker_json, w.policies_json, w.coordinators_json,
        w.date::text AS date, w.start_time::text AS start_time, w.end_time::text AS end_time,
        w.venue, w.fee_paise, w.capacity, w.status,
        (
          SELECT count(*)::int
          FROM order_attendees oa
          INNER JOIN orders o ON o.id = oa.order_id
          WHERE oa.workshop_id = w.id
            AND o.status IN ('PENDING', 'APPROVED')
        ) + (
          SELECT count(*)::int
          FROM payment_intents pi
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pi.order_draft_json->'attendees', '[]'::jsonb)) AS att
          WHERE pi.state = 'HOLD'
            AND pi.expires_at > NOW()
            AND (att->>'workshop_id') = w.id::text
        ) AS occupied_seats,
        NOW() AS server_now
      FROM workshops w
      WHERE w.slug = ${cleanSlug}
        AND w.status IN ('OPEN', 'CLOSED')
      LIMIT 1
    `),
    db
      .select()
      .from(discountRules)
      .where(and(eq(discountRules.is_active, true), eq(discountRules.rule_type, "GROUP_SEATS")))
      .orderBy(asc(discountRules.min_qty), asc(discountRules.id)),
    userId != null ? getUserRegistrationsMap(userId, cleanSlug) : Promise.resolve(null),
  ]);

  const ws = (wsRes.rows?.[0] ?? null) as Record<string, any> | null;
  if (!ws) {
    throw new WorkshopServiceError("Workshop not found", 404, "WORKSHOP_NOT_FOUND");
  }

  const wsId = Number(ws.id);
  const occupied = Number(ws.occupied_seats) || 0;
  const capacity = Number(ws.capacity) || 0;
  const availableSeats = Math.max(0, capacity - occupied);
  const serverNowIso =
    ws.server_now instanceof Date
      ? ws.server_now.toISOString()
      : new Date(ws.server_now).toISOString();
  const regs = myRegsMap?.get(wsId) ?? [];
  const selfReg = regs.find((r) => r.is_self) ?? regs[0] ?? null;
  const { server_now: _sn, occupied_seats: _occ, ...rest } = ws;

  return {
    workshop: {
      ...rest,
      id: wsId,
      fee_paise: Number(ws.fee_paise),
      capacity,
      occupied_seats: occupied,
      available_seats: availableSeats,
      is_sold_out: ws.status === "CLOSED" || availableSeats <= 0,
      my_registration: selfReg
        ? {
            order_id: selfReg.order_id,
            pass_code: selfReg.pass_code,
            status: selfReg.status,
            is_self: selfReg.is_self,
            count: regs.length,
          }
        : null,
    },
    discount_rules: activeRuleRows.map(normalizeDiscountRuleRow),
    server_now: serverNowIso,
  };
}

// ── 2. AUTHENTICATED CHECKOUT FLOW ──────────────────────────────────────────

export async function createPaymentIntent(
  userId: number,
  input: CreatePaymentIntentInput,
) {
  const uniqueWorkshopIds = Array.from(new Set(input.workshop_ids)).sort((a, b) => a - b);

  // Enforce single-workshop-per-order product rule (bulk seats allowed for one workshop)
  if (uniqueWorkshopIds.length !== 1) {
    throw new WorkshopServiceError(
      "Each order must target a single workshop. Use bulk seats to register multiple attendees.",
      400,
      "SINGLE_WORKSHOP_ONLY",
    );
  }

  // Ensure every attendee targets the selected workshop
  const targetWorkshopId = uniqueWorkshopIds[0];
  for (const att of input.attendees) {
    if (att.workshop_id !== targetWorkshopId) {
      throw new WorkshopServiceError(
        "Each attendee must reference the selected workshop",
        400,
        "ATTENDEE_WORKSHOP_MISMATCH",
      );
    }
  }

  try {
    return await db.transaction(async (tx) => {
      const now = await getServerNow(tx);

      // 1. Lock the user row FIRST to serialize per-user hold lifecycle (prevents
      // concurrent max-1-HOLD bypasses and AB-BA deadlocks with submitWorkshopOrder).
      const [userRow] = await tx
        .select({ email: users.email, phone: users.phone })
        .from(users)
        .where(eq(users.user_id, userId))
        .for("update");

      if (!userRow) {
        throw new WorkshopServiceError("User account not found", 401, "USER_NOT_FOUND");
      }

      // 2. Expire only THIS user's stale holds (avoids cross-user lock contention)
      await tx
        .update(paymentIntents)
        .set({ state: "EXPIRED" })
        .where(
          and(
            eq(paymentIntents.user_id, userId),
            eq(paymentIntents.state, "HOLD"),
            lte(paymentIntents.expires_at, now),
          ),
        );

      // 3. Reject duplicate attendee seats for the same person + workshop in this request
      const seenSeats = new Set<string>();
      for (const att of input.attendees) {
        const seatKey = `${att.workshop_id}|${att.attendee_email.trim().toLowerCase()}`;
        const phoneKey = `${att.workshop_id}|p:${normalizePhone(att.attendee_phone)}`;
        if (seenSeats.has(seatKey) || (normalizePhone(att.attendee_phone) !== "" && seenSeats.has(phoneKey))) {
          throw new WorkshopServiceError(
            `Duplicate attendee entry detected for ${att.attendee_name}. Each seat must be a distinct attendee.`,
            409,
            "DUPLICATE_ATTENDEE_IN_ORDER",
          );
        }
        seenSeats.add(seatKey);
        if (normalizePhone(att.attendee_phone) !== "") seenSeats.add(phoneKey);
      }

      // 4. Lock workshop rows in sorted ID order (deadlock-free)
      const lockedWorkshops = await tx
        .select()
        .from(workshops)
        .where(inArray(workshops.id, uniqueWorkshopIds))
        .orderBy(asc(workshops.id))
        .for("update");

      if (lockedWorkshops.length !== uniqueWorkshopIds.length) {
        throw new WorkshopServiceError(
          "One or more selected workshops do not exist",
          404,
          "WORKSHOP_NOT_FOUND",
        );
      }

      for (const ws of lockedWorkshops) {
        if (ws.status !== "OPEN") {
          throw new WorkshopServiceError(
            `${ws.title} is currently closed for registration`,
            409,
            "WORKSHOP_CLOSED",
          );
        }
      }

      // 5. Fetch user's existing active registrations (for duplicate self-reg guard AND
      //    non-blocking overlap check against previously registered separate workshops)
      const userEmail = userRow.email.trim().toLowerCase();
      const userPhoneNorm = normalizePhone(userRow.phone);

      const existingUserSeats = await tx
        .select({
          workshop_id: orderAttendees.workshop_id,
          attendee_email: orderAttendees.attendee_email,
          attendee_phone: orderAttendees.attendee_phone,
          pass_code: orders.pass_code,
          status: orders.status,
        })
        .from(orderAttendees)
        .innerJoin(orders, eq(orderAttendees.order_id, orders.id))
        .where(
          and(
            eq(orders.user_id, userId),
            inArray(orders.status, ["PENDING", "APPROVED"]),
          ),
        );

      let selfIncludedInOrder = false;
      for (const att of input.attendees) {
        const attIsSelf =
          att.is_self === true ||
          att.attendee_email.trim().toLowerCase() === userEmail ||
          (userPhoneNorm !== "" && normalizePhone(att.attendee_phone) === userPhoneNorm);

        if (attIsSelf) {
          selfIncludedInOrder = true;
          const dup = existingUserSeats.find(
            (seat) =>
              seat.workshop_id === att.workshop_id &&
              (seat.attendee_email.trim().toLowerCase() === userEmail ||
                (userPhoneNorm !== "" && normalizePhone(seat.attendee_phone) === userPhoneNorm)),
          );
          if (dup) {
            const wsTitle = lockedWorkshops.find((w) => w.id === att.workshop_id)?.title || "this workshop";
            throw new WorkshopServiceError(
              `You already have a ${dup.status.toLowerCase()} registration for ${wsTitle} (${dup.pass_code}). Remove yourself to register other attendees.`,
              409,
              "DUPLICATE_SELF_REGISTRATION",
              { workshop_id: att.workshop_id, pass_code: dup.pass_code, status: dup.status },
            );
          }
        }
      }

      // 4. Seat availability check (excluding this user's prior HOLD which we supersede below)
      const occupiedMap = await computeWorkshopOccupiedSeats(
        tx,
        uniqueWorkshopIds,
        now,
        undefined,
        userId,
      );

      const requestedPerWorkshop = new Map<number, number>();
      for (const att of input.attendees) {
        requestedPerWorkshop.set(
          att.workshop_id,
          (requestedPerWorkshop.get(att.workshop_id) ?? 0) + 1,
        );
      }

      for (const ws of lockedWorkshops) {
        const needed = requestedPerWorkshop.get(ws.id) ?? 0;
        const occ = occupiedMap.get(ws.id) ?? { approved_or_pending: 0, active_holds: 0 };
        const available = Math.max(0, ws.capacity - (occ.approved_or_pending + occ.active_holds));
        if (needed > available) {
          throw new WorkshopServiceError(
            available === 0
              ? `${ws.title} is sold out right now. Please try again in a few minutes if a payment hold expires.`
              : `Only ${available} seat(s) left for ${ws.title}.`,
            409,
            "INSUFFICIENT_SEATS",
            { workshop_id: ws.id, available_seats: available, requested_seats: needed },
          );
        }
      }

      // 6. Non-blocking time-overlap check ONLY when user registers themselves for a workshop
      //    overlapping a separate workshop they previously registered themselves for.
      let overlaps: ReturnType<typeof detectWorkshopOverlaps> = [];
      if (selfIncludedInOrder) {
        const otherSelfWsIds = Array.from(
          new Set(
            existingUserSeats
              .filter(
                (seat) =>
                  seat.workshop_id !== targetWorkshopId &&
                  (seat.attendee_email.trim().toLowerCase() === userEmail ||
                    (userPhoneNorm !== "" && normalizePhone(seat.attendee_phone) === userPhoneNorm)),
              )
              .map((seat) => seat.workshop_id),
          ),
        );
        if (otherSelfWsIds.length > 0) {
          const otherWorkshops = await tx
            .select({
              id: workshops.id,
              title: workshops.title,
              date: workshops.date,
              start_time: workshops.start_time,
              end_time: workshops.end_time,
              fee_paise: workshops.fee_paise,
            })
            .from(workshops)
            .where(inArray(workshops.id, otherSelfWsIds));
          overlaps = detectWorkshopOverlaps([lockedWorkshops[0], ...otherWorkshops]).filter(
            (p) => p.workshop_a_id === targetWorkshopId || p.workshop_b_id === targetWorkshopId,
          );
        }
      }

      if (overlaps.length > 0 && input.overlap_acknowledged !== true) {
        throw new WorkshopServiceError(
          "This workshop overlaps with a session you are already registered for. Please confirm to continue.",
          409,
          "TIME_OVERLAP_CONFIRM_REQUIRED",
          { overlaps },
        );
      }

      // 7. Server-side GROUP_SEATS-only pricing computation
      const activeRuleRows = await tx
        .select()
        .from(discountRules)
        .where(and(eq(discountRules.is_active, true), eq(discountRules.rule_type, "GROUP_SEATS")));

      const pricing = calculatePricing(
        lockedWorkshops,
        input.attendees,
        activeRuleRows.map(normalizeDiscountRuleRow),
      );

      // 7. Supersede any existing active HOLD for this user (max 1 active HOLD per user)
      await tx
        .update(paymentIntents)
        .set({ state: "CANCELLED" })
        .where(and(eq(paymentIntents.user_id, userId), eq(paymentIntents.state, "HOLD")));

      // 8. Lock candidate UPI accounts in sorted ID order & pick lowest-load QR
      const lockedUpiRows = await tx
        .select()
        .from(upiAccounts)
        .where(eq(upiAccounts.status, "ACTIVE"))
        .orderBy(asc(upiAccounts.id))
        .for("update");

      const loadMap = await computeRollingUpiLoad(
        tx,
        lockedUpiRows.map((u) => u.upi_code),
        now,
      );

      const selectedUpi = selectOptimalUpiAccount(
        lockedUpiRows as UpiAccountCandidate[],
        loadMap,
        pricing.total_paise,
        [],
        input.channel,
      );

      if (!selectedUpi) {
        logWorkshopEvent("warn", "checkout_no_active_qr", {
          user_id: userId,
          workshop_ids: uniqueWorkshopIds,
          expected_amount_paise: pricing.total_paise,
        });
        throw new WorkshopServiceError(
          "Payments temporarily paused due to high demand — please retry shortly or contact a coordinator.",
          503,
          "NO_ACTIVE_QR_AVAILABLE",
        );
      }

      // 9. Insert 7-minute payment intent HOLD
      const expiresAt = new Date(now.getTime() + HOLD_DURATION_SECONDS * 1000);
      const draft: PaymentIntentDraftJson = {
        workshop_ids: uniqueWorkshopIds,
        attendees: input.attendees,
        overlap_acknowledged: overlaps.length > 0 && input.overlap_acknowledged === true,
        applied_discount_rule_id: pricing.applied_rule?.id ?? null,
        subtotal_paise: pricing.subtotal_paise,
        discount_paise: pricing.discount_paise,
      };

      const [intent] = await tx
        .insert(paymentIntents)
        .values({
          user_id: userId,
          assigned_upi_code: selectedUpi.upi_code,
          order_draft_json: draft,
          expected_amount_paise: pricing.total_paise,
          channel: input.channel,
          excluded_upi_codes: [],
          expires_at: expiresAt,
          state: "HOLD",
        })
        .returning();

      invalidatePublicWorkshopCache();
      logWorkshopEvent("info", "payment_intent_created", {
        user_id: userId,
        intent_id: intent.id,
        upi_code: selectedUpi.upi_code,
        expected_amount_paise: pricing.total_paise,
        workshop_ids: uniqueWorkshopIds,
      });

      return {
        intent_id: intent.id,
        upi_code: selectedUpi.upi_code,
        qr_image_url: selectedUpi.qr_image_url,
        upi_id: selectedUpi.upi_id,
        owner_label: selectedUpi.owner_name,
        expected_amount_paise: pricing.total_paise,
        pricing,
        remaining_seconds: HOLD_DURATION_SECONDS,
        server_now: now.toISOString(),
        expires_at: expiresAt.toISOString(),
        overlap_acknowledged: draft.overlap_acknowledged,
      };
    });
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    handleDbError(err);
  }
}

export async function getPaymentIntentById(userId: number, intentId: string) {
  const now = await getServerNow(db);

  const [intent] = await db
    .select()
    .from(paymentIntents)
    .where(eq(paymentIntents.id, intentId))
    .limit(1);

  if (!intent) {
    throw new WorkshopServiceError("Payment session not found", 404, "INTENT_NOT_FOUND");
  }

  if (intent.user_id !== userId) {
    throw new WorkshopServiceError(
      "You do not have access to this payment session",
      403,
      "FORBIDDEN",
    );
  }

  let effectiveState: string = intent.state;
  const remainingMs = intent.expires_at.getTime() - now.getTime();
  const isActuallyExpired = remainingMs <= 0;
  const remainingSeconds = isActuallyExpired ? 0 : Math.ceil(remainingMs / 1000);
  const graceExpired =
    now.getTime() - intent.expires_at.getTime() > GRACE_WINDOW_HOURS * 60 * 60 * 1000;

  if (intent.state === "HOLD" && isActuallyExpired) {
    await db
      .update(paymentIntents)
      .set({ state: "EXPIRED" })
      .where(and(eq(paymentIntents.id, intent.id), eq(paymentIntents.state, "HOLD")));
    effectiveState = "EXPIRED";
  }

  let upiInfo: {
    upi_code: string;
    upi_id: string;
    qr_image_url: string;
    owner_name: string;
    status: string;
  } | null = null;

  if (intent.assigned_upi_code) {
    const [acc] = await db
      .select({
        upi_code: upiAccounts.upi_code,
        upi_id: upiAccounts.upi_id,
        qr_image_url: upiAccounts.qr_image_url,
        owner_name: upiAccounts.owner_name,
        status: upiAccounts.status,
      })
      .from(upiAccounts)
      .where(eq(upiAccounts.upi_code, intent.assigned_upi_code))
      .limit(1);
    upiInfo = acc ?? null;
  }

  const isQrDisabled =
    !upiInfo || upiInfo.status === "EMERGENCY_DISABLED";

  if (isQrDisabled && effectiveState === "HOLD") {
    effectiveState = "QR_DISABLED";
  }

  let existingOrder: { pass_code: string; status: string } | null = null;
  if (intent.state === "SUBMITTED") {
    const [ord] = await db
      .select({ pass_code: orders.pass_code, status: orders.status })
      .from(orders)
      .where(eq(orders.intent_id, intent.id))
      .limit(1);
    existingOrder = ord ?? null;
  }

  return {
    intent_id: intent.id,
    state: effectiveState,
    upi_code: upiInfo?.upi_code ?? intent.assigned_upi_code,
    upi_id: isQrDisabled ? null : (upiInfo?.upi_id ?? null),
    qr_image_url: isQrDisabled ? null : (upiInfo?.qr_image_url ?? null),
    owner_label: upiInfo?.owner_name ?? null,
    expected_amount_paise: intent.expected_amount_paise,
    order_draft: intent.order_draft_json,
    remaining_seconds: effectiveState === "HOLD" ? remainingSeconds : 0,
    server_now: now.toISOString(),
    expires_at: intent.expires_at.toISOString(),
    qr_disabled: isQrDisabled,
    grace_expired: graceExpired,
    existing_order: existingOrder,
  };
}

export async function switchPaymentIntentQr(userId: number, intentId: string) {
  try {
    return await db.transaction(async (tx) => {
      const now = await getServerNow(tx);

      // Serialize per user to maintain max-1 active HOLD invariant
      await tx
        .select({ user_id: users.user_id })
        .from(users)
        .where(eq(users.user_id, userId))
        .for("update");

      const [intent] = await tx
        .select()
        .from(paymentIntents)
        .where(eq(paymentIntents.id, intentId))
        .for("update");

      if (!intent) {
        throw new WorkshopServiceError("Payment session not found", 404, "INTENT_NOT_FOUND");
      }

      if (intent.user_id !== userId) {
        throw new WorkshopServiceError(
          "You do not have access to this payment session",
          403,
          "FORBIDDEN",
        );
      }

      if (intent.state === "SUBMITTED") {
        throw new WorkshopServiceError(
          "An order has already been submitted for this payment session",
          409,
          "INTENT_ALREADY_SUBMITTED",
        );
      }

      if (intent.state === "SWITCHED" || intent.state === "CANCELLED") {
        throw new WorkshopServiceError(
          "This payment session is no longer active. Please start a fresh checkout.",
          409,
          "INTENT_INACTIVE",
        );
      }

      if (intent.state === "EXPIRED" || intent.expires_at.getTime() <= now.getTime()) {
        throw new WorkshopServiceError(
          "This payment hold has expired. Start a fresh checkout to check live seat availability.",
          409,
          "INTENT_EXPIRED",
        );
      }

      // Enforce per-user rate limit only after ownership and active state are validated
      if (!checkSwitchQrRateLimit(userId)) {
        throw new WorkshopServiceError(
          "Too many QR switches. Please wait a few minutes before switching again.",
          429,
          "SWITCH_QR_RATE_LIMITED",
        );
      }

      const excluded = Array.from(
        new Set([
          ...(intent.excluded_upi_codes || []),
          ...(intent.assigned_upi_code ? [intent.assigned_upi_code] : []),
        ]),
      );

      const lockedUpiRows = await tx
        .select()
        .from(upiAccounts)
        .where(eq(upiAccounts.status, "ACTIVE"))
        .orderBy(asc(upiAccounts.id))
        .for("update");

      const loadMap = await computeRollingUpiLoad(
        tx,
        lockedUpiRows.map((u) => u.upi_code),
        now,
        intent.id,
      );

      const nextUpi = selectOptimalUpiAccount(
        lockedUpiRows as UpiAccountCandidate[],
        loadMap,
        intent.expected_amount_paise,
        excluded,
        intent.channel,
      );

      if (!nextUpi) {
        logWorkshopEvent("warn", "switch_qr_no_backup", {
          user_id: userId,
          intent_id: intent.id,
          upi_code: intent.assigned_upi_code,
          excluded_upi_codes: excluded,
        });
        throw new WorkshopServiceError(
          "No backup payment QR is currently available. Please retry shortly or contact a coordinator.",
          409,
          "NO_BACKUP_QR_AVAILABLE",
        );
      }

      // Mark previous intent SWITCHED
      await tx
        .update(paymentIntents)
        .set({ state: "SWITCHED" })
        .where(eq(paymentIntents.id, intent.id));

      const expiresAt = new Date(now.getTime() + HOLD_DURATION_SECONDS * 1000);
      const [newIntent] = await tx
        .insert(paymentIntents)
        .values({
          user_id: userId,
          assigned_upi_code: nextUpi.upi_code,
          order_draft_json: intent.order_draft_json,
          expected_amount_paise: intent.expected_amount_paise,
          channel: intent.channel,
          excluded_upi_codes: excluded,
          expires_at: expiresAt,
          state: "HOLD",
        })
        .returning();

      logWorkshopEvent("info", "switch_qr_succeeded", {
        user_id: userId,
        previous_intent_id: intent.id,
        intent_id: newIntent.id,
        previous_upi_code: intent.assigned_upi_code,
        upi_code: nextUpi.upi_code,
      });

      return {
        intent_id: newIntent.id,
        previous_intent_id: intent.id,
        upi_code: nextUpi.upi_code,
        qr_image_url: nextUpi.qr_image_url,
        upi_id: nextUpi.upi_id,
        owner_label: nextUpi.owner_name,
        expected_amount_paise: newIntent.expected_amount_paise,
        remaining_seconds: HOLD_DURATION_SECONDS,
        server_now: now.toISOString(),
        expires_at: expiresAt.toISOString(),
      };
    });
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    handleDbError(err);
  }
}

export async function submitWorkshopOrder(userId: number, input: SubmitOrderInput) {
  const cleanUtr = input.utr_number.trim();
  const cleanSenderUpi = input.sender_upi_id.trim();

  try {
    return await db.transaction(async (tx) => {
      const now = await getServerNow(tx);

      // 0. Lock user row FIRST (matches createPaymentIntent lock order to avoid AB-BA
      // deadlocks and serializes concurrent same-idempotency-key double submits!).
      await tx
        .select({ user_id: users.user_id })
        .from(users)
        .where(eq(users.user_id, userId))
        .for("update");

      // 1. Idempotency replay guard (runs under user lock so double-submit replays 200)
      const [existingByKey] = await tx
        .select()
        .from(orders)
        .where(eq(orders.idempotency_key, input.idempotency_key))
        .limit(1);

      if (existingByKey) {
        if (existingByKey.user_id !== userId) {
          throw new WorkshopServiceError(
            "Idempotency key belongs to another account",
            403,
            "FORBIDDEN",
          );
        }
        return {
          replayed: true,
          order: {
            id: existingByKey.id,
            pass_code: existingByKey.pass_code,
            status: existingByKey.status,
            amount_paise: existingByKey.amount_paise,
            utr_number: existingByKey.utr_number,
            assigned_upi_code: existingByKey.assigned_upi_code,
            over_capacity_flag: existingByKey.over_capacity_flag,
            overlap_acknowledged: existingByKey.overlap_acknowledged,
            created_at: existingByKey.created_at,
          },
        };
      }

      // 2. Lock payment intent
      const [intent] = await tx
        .select()
        .from(paymentIntents)
        .where(eq(paymentIntents.id, input.intent_id))
        .for("update");

      if (!intent) {
        throw new WorkshopServiceError("Payment session not found", 404, "INTENT_NOT_FOUND");
      }

      if (intent.user_id !== userId) {
        throw new WorkshopServiceError(
          "You do not have access to this payment session",
          403,
          "FORBIDDEN",
        );
      }

      const [existingByIntent] = await tx
        .select()
        .from(orders)
        .where(eq(orders.intent_id, intent.id))
        .limit(1);

      if (existingByIntent || intent.state === "SUBMITTED") {
        throw new WorkshopServiceError(
          "This payment session has already been submitted.",
          409,
          "INTENT_ALREADY_SUBMITTED",
          existingByIntent ? { pass_code: existingByIntent.pass_code } : undefined,
        );
      }

      if (intent.state === "SWITCHED" || intent.state === "CANCELLED") {
        throw new WorkshopServiceError(
          "This QR session was replaced or cancelled. Please submit UTR on your active QR session.",
          409,
          "INTENT_INACTIVE",
        );
      }

      if (!intent.assigned_upi_code) {
        throw new WorkshopServiceError(
          "The QR account assigned to this session was removed before submission. Please contact a coordinator if you already paid.",
          409,
          "QR_REMOVED",
        );
      }

      // Enforce 24h grace window for BOTH EXPIRED intents and stale unswept HOLD intents
      if (intent.state === "EXPIRED" || intent.state === "HOLD") {
        const expiredMsAgo = now.getTime() - intent.expires_at.getTime();
        if (expiredMsAgo > GRACE_WINDOW_HOURS * 60 * 60 * 1000) {
          throw new WorkshopServiceError(
            "This payment session expired more than 24 hours ago. Please contact a coordinator with your UTR.",
            409,
            "GRACE_WINDOW_EXPIRED",
          );
        }
      }

      // 3. Check seat availability (never silently reject debited money; flag over_capacity_flag instead!)
      const draft = intent.order_draft_json;
      const targetWorkshopIds = Array.from(new Set(draft.workshop_ids || [])).sort((a, b) => a - b);

      const lockedWorkshops = await tx
        .select()
        .from(workshops)
        .where(inArray(workshops.id, targetWorkshopIds))
        .orderBy(asc(workshops.id))
        .for("update");

      const occupiedMap = await computeWorkshopOccupiedSeats(
        tx,
        targetWorkshopIds,
        now,
        intent.id,
      );

      const requestedPerWorkshop = new Map<number, number>();
      for (const att of draft.attendees || []) {
        requestedPerWorkshop.set(
          att.workshop_id,
          (requestedPerWorkshop.get(att.workshop_id) ?? 0) + 1,
        );
      }

      let overCapacityFlag = false;
      for (const ws of lockedWorkshops) {
        const needed = requestedPerWorkshop.get(ws.id) ?? 0;
        const occ = occupiedMap.get(ws.id) ?? { approved_or_pending: 0, active_holds: 0 };
        const available = Math.max(0, ws.capacity - (occ.approved_or_pending + occ.active_holds));
        if (needed > available) {
          overCapacityFlag = true;
        }
      }

      // 4. Generate unique Pass Code and insert order using a SAVEPOINT per attempt
      // so PG 23505 never aborts the outer transaction (prevents 25P02!).
      let insertedOrder: typeof orders.$inferSelect | null = null;
      let attempts = 0;

      while (!insertedOrder && attempts < 5) {
        attempts += 1;
        const passCode = generatePassCode();
        try {
          const [row] = await tx.transaction(async (sp) =>
            sp
              .insert(orders)
              .values({
                pass_code: passCode,
                user_id: userId,
                intent_id: intent.id,
                idempotency_key: input.idempotency_key,
                buyer_name: input.buyer_name.trim(),
                buyer_email: input.buyer_email.trim().toLowerCase(),
                buyer_phone: input.buyer_phone.trim(),
                sender_upi_id: cleanSenderUpi,
                assigned_upi_code: intent.assigned_upi_code!,
                utr_number: cleanUtr,
                receipt_url: null,
                amount_paise: intent.expected_amount_paise,
                discount_rule_id: draft.applied_discount_rule_id ?? null,
                overlap_acknowledged: draft.overlap_acknowledged === true,
                over_capacity_flag: overCapacityFlag,
                channel: intent.channel,
                status: "PENDING",
                match_source: null,
              })
              .returning(),
          );
          insertedOrder = row;
        } catch (insertErr) {
          const { code, constraint } = getPgErrorMeta(insertErr);
          if (code === "23505" && constraint?.includes("pass_code") && attempts < 5) {
            continue;
          }
          if (code === "23505" && constraint?.includes("idempotency")) {
            const [replayed] = await tx
              .select()
              .from(orders)
              .where(eq(orders.idempotency_key, input.idempotency_key))
              .limit(1);
            if (replayed && replayed.user_id === userId) {
              return {
                replayed: true,
                order: {
                  id: replayed.id,
                  pass_code: replayed.pass_code,
                  status: replayed.status,
                  amount_paise: replayed.amount_paise,
                  utr_number: replayed.utr_number,
                  assigned_upi_code: replayed.assigned_upi_code,
                  over_capacity_flag: replayed.over_capacity_flag,
                  overlap_acknowledged: replayed.overlap_acknowledged,
                  created_at: replayed.created_at,
                },
              };
            }
            throw new WorkshopServiceError("Idempotency key belongs to another account", 403, "FORBIDDEN");
          }
          if (code === "23505" && constraint?.includes("utr")) {
            logWorkshopEvent("warn", "order_duplicate_utr", {
              user_id: userId,
              intent_id: intent.id,
              upi_code: intent.assigned_upi_code,
              utr_number: cleanUtr,
            });
            throw new WorkshopServiceError(
              "This 12-digit UTR number has already been submitted for another order.",
              409,
              "DUPLICATE_UTR",
            );
          }
          if (code === "23505" && constraint?.includes("intent")) {
            throw new WorkshopServiceError(
              "This payment session has already been submitted.",
              409,
              "INTENT_ALREADY_SUBMITTED",
            );
          }
          throw insertErr;
        }
      }

      if (!insertedOrder) {
        throw new WorkshopServiceError("Could not generate a unique pass code. Please retry.", 500);
      }

      // 5. Insert attendee rows
      if (draft.attendees && draft.attendees.length > 0) {
        await tx.insert(orderAttendees).values(
          draft.attendees.map((att) => ({
            order_id: insertedOrder.id,
            workshop_id: att.workshop_id,
            attendee_name: att.attendee_name.trim(),
            attendee_email: att.attendee_email.trim().toLowerCase(),
            attendee_phone: att.attendee_phone.trim(),
            college: att.college.trim(),
          })),
        );
      }

      // 6. Finalize intent state
      await tx
        .update(paymentIntents)
        .set({ state: "SUBMITTED" })
        .where(eq(paymentIntents.id, intent.id));

      invalidatePublicWorkshopCache();
      logWorkshopEvent("info", "order_submitted", {
        user_id: userId,
        intent_id: intent.id,
        order_id: insertedOrder.id,
        pass_code: insertedOrder.pass_code,
        upi_code: insertedOrder.assigned_upi_code,
        utr_number: insertedOrder.utr_number,
        over_capacity_flag: insertedOrder.over_capacity_flag,
      });

      return {
        replayed: false,
        order: {
          id: insertedOrder.id,
          pass_code: insertedOrder.pass_code,
          status: insertedOrder.status,
          amount_paise: insertedOrder.amount_paise,
          utr_number: insertedOrder.utr_number,
          assigned_upi_code: insertedOrder.assigned_upi_code,
          over_capacity_flag: insertedOrder.over_capacity_flag,
          overlap_acknowledged: insertedOrder.overlap_acknowledged,
          created_at: insertedOrder.created_at,
        },
      };
    });
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    handleDbError(err);
  }
}

export async function getUserWorkshopOrders(userId: number) {
  // Single SQL query aggregates attendees per order via json_agg (1 RTT instead of 2)
  const result = await db.execute(sql`
    SELECT
      o.id, o.pass_code, o.status, o.amount_paise, o.utr_number, o.sender_upi_id,
      o.overlap_acknowledged, o.over_capacity_flag, o.rejection_reason,
      o.created_at, o.reviewed_at,
      COALESCE(
        (
          SELECT json_agg(
            json_build_object(
              'id', oa.id,
              'order_id', oa.order_id,
              'workshop_id', oa.workshop_id,
              'attendee_name', oa.attendee_name,
              'attendee_email', oa.attendee_email,
              'attendee_phone', oa.attendee_phone,
              'college', oa.college,
              'checked_in_at', oa.checked_in_at,
              'workshop_title', w.title,
              'workshop_slug', w.slug,
              'workshop_date', w.date::text,
              'start_time', w.start_time::text,
              'end_time', w.end_time::text,
              'venue', w.venue
            )
            ORDER BY oa.id
          )
          FROM order_attendees oa
          INNER JOIN workshops w ON w.id = oa.workshop_id
          WHERE oa.order_id = o.id
        ),
        '[]'::json
      ) AS attendees
    FROM orders o
    WHERE o.user_id = ${userId}::bigint
    ORDER BY o.created_at DESC
  `);

  return (result.rows as Array<Record<string, any>>).map((row) => ({
    ...row,
    amount_paise: Number(row.amount_paise) || 0,
    attendees: Array.isArray(row.attendees) ? row.attendees : [],
  }));
}

// ── 3. ADMIN VERIFICATION & QR POOL ─────────────────────────────────────────

export async function listAdminWorkshopCatalog() {
  return db
    .select({
      id: workshops.id,
      slug: workshops.slug,
      title: workshops.title,
      date: workshops.date,
      start_time: workshops.start_time,
      end_time: workshops.end_time,
      venue: workshops.venue,
      status: workshops.status,
      capacity: workshops.capacity,
    })
    .from(workshops)
    .orderBy(asc(workshops.date), asc(workshops.start_time), asc(workshops.id));
}

export async function listAdminWorkshopOrders(
  adminId: number,
  isPrivileged: boolean,
  query: AdminOrdersQueryInput,
) {
  // Non-privileged admins are strictly scoped to their own owner_admin_id QRs
  const enforceOwnerScope = !isPrivileged || query.scope === "mine";

  const conditions = [];
  if (enforceOwnerScope) {
    conditions.push(eq(upiAccounts.owner_admin_id, adminId));
  }
  if (query.upi_code) {
    conditions.push(eq(orders.assigned_upi_code, query.upi_code));
  }
  if (query.status) {
    conditions.push(eq(orders.status, query.status));
  }
  if (query.channel) {
    conditions.push(eq(orders.channel, query.channel));
  }
  if (query.workshop_id != null) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM order_attendees oa WHERE oa.order_id = ${orders.id} AND oa.workshop_id = ${query.workshop_id}::int)`,
    );
  }
  if (query.q && query.q.trim().length > 0) {
    const pattern = `%${escapeLikePattern(query.q.trim())}%`;
    conditions.push(
      or(
        ilike(orders.utr_number, pattern),
        ilike(orders.sender_upi_id, pattern),
        ilike(orders.buyer_name, pattern),
        ilike(orders.buyer_phone, pattern),
        ilike(orders.pass_code, pattern),
        sql`EXISTS (
          SELECT 1 FROM order_attendees oa
          WHERE oa.order_id = ${orders.id}
            AND (
              oa.attendee_name ILIKE ${pattern}
              OR oa.attendee_phone ILIKE ${pattern}
              OR oa.attendee_email ILIKE ${pattern}
            )
        )`,
      ),
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const scopeWhere = enforceOwnerScope ? eq(upiAccounts.owner_admin_id, adminId) : undefined;

  // Single parallel wave: paginated orders + json_agg attendees + window total + scoped KPI counts
  const [orderRows, summaryRows] = await Promise.all([
    db
      .select({
        id: orders.id,
        pass_code: orders.pass_code,
        user_id: orders.user_id,
        buyer_name: orders.buyer_name,
        buyer_email: orders.buyer_email,
        buyer_phone: orders.buyer_phone,
        sender_upi_id: orders.sender_upi_id,
        assigned_upi_code: orders.assigned_upi_code,
        upi_owner_name: upiAccounts.owner_name,
        upi_status: upiAccounts.status,
        utr_number: orders.utr_number,
        amount_paise: orders.amount_paise,
        overlap_acknowledged: orders.overlap_acknowledged,
        over_capacity_flag: orders.over_capacity_flag,
        channel: orders.channel,
        status: orders.status,
        match_source: orders.match_source,
        rejection_reason: orders.rejection_reason,
        reviewed_by: orders.reviewed_by,
        reviewed_at: orders.reviewed_at,
        created_at: orders.created_at,
        __total_count: sql<number>`count(*) OVER()::int`,
        attendees: sql<Array<Record<string, unknown>>>`COALESCE(
          (
            SELECT json_agg(
              json_build_object(
                'id', oa.id,
                'order_id', oa.order_id,
                'workshop_id', oa.workshop_id,
                'attendee_name', oa.attendee_name,
                'attendee_email', oa.attendee_email,
                'attendee_phone', oa.attendee_phone,
                'college', oa.college,
                'checked_in_at', oa.checked_in_at,
                'workshop_title', w.title
              )
              ORDER BY oa.id
            )
            FROM order_attendees oa
            INNER JOIN workshops w ON w.id = oa.workshop_id
            WHERE oa.order_id = ${orders.id}
          ),
          '[]'::json
        )`,
      })
      .from(orders)
      .innerJoin(upiAccounts, eq(orders.assigned_upi_code, upiAccounts.upi_code))
      .where(whereClause)
      .orderBy(desc(orders.created_at))
      .limit(query.limit)
      .offset(query.offset),
    db
      .select({
        pending_total: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'PENDING')::int`,
        approved_total: sql<number>`count(*) FILTER (WHERE ${orders.status} = 'APPROVED')::int`,
      })
      .from(orders)
      .innerJoin(upiAccounts, eq(orders.assigned_upi_code, upiAccounts.upi_code))
      .where(scopeWhere),
  ]);

  let total = orderRows.length > 0 ? Number(orderRows[0].__total_count) || 0 : 0;
  if (orderRows.length === 0 && query.offset > 0) {
    const [countRow] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(orders)
      .innerJoin(upiAccounts, eq(orders.assigned_upi_code, upiAccounts.upi_code))
      .where(whereClause);
    total = Number(countRow?.total) || 0;
  }

  const summary = {
    pending_total: Number(summaryRows[0]?.pending_total) || 0,
    approved_total: Number(summaryRows[0]?.approved_total) || 0,
  };

  return {
    orders: orderRows.map(({ __total_count: _tc, attendees, ...rest }) => ({
      ...rest,
      attendees: Array.isArray(attendees) ? attendees : [],
    })),
    total,
    scoped_to_owner: enforceOwnerScope,
    summary,
  };
}

export async function updateAdminOrderStatus(
  adminId: number,
  isPrivileged: boolean,
  orderId: string,
  input: UpdateOrderStatusInput,
) {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          order: orders,
          owner_admin_id: upiAccounts.owner_admin_id,
        })
        .from(orders)
        .innerJoin(upiAccounts, eq(orders.assigned_upi_code, upiAccounts.upi_code))
        .where(eq(orders.id, orderId))
        .for("update", { of: orders });

      if (!row) {
        throw new WorkshopServiceError("Order not found", 404, "ORDER_NOT_FOUND");
      }

      if (!isPrivileged && row.owner_admin_id !== adminId) {
        throw new WorkshopServiceError(
          "You can only verify orders assigned to your own UPI QR account",
          403,
          "FORBIDDEN",
        );
      }

      if (row.order.status !== "PENDING") {
        throw new WorkshopServiceError(
          `Order is already ${row.order.status}`,
          409,
          "ORDER_ALREADY_REVIEWED",
        );
      }

      const now = await getServerNow(tx);

      const [updated] = await tx
        .update(orders)
        .set({
          status: input.status,
          rejection_reason:
            input.status === "REJECTED" ? input.rejection_reason?.trim() || null : null,
          reviewed_by: adminId,
          reviewed_at: now,
          match_source: "MANUAL",
        })
        .where(eq(orders.id, orderId))
        .returning();

      invalidatePublicWorkshopCache();
      logWorkshopEvent("info", "admin_order_status_updated", {
        admin_id: adminId,
        order_id: updated.id,
        pass_code: updated.pass_code,
        upi_code: updated.assigned_upi_code,
        utr_number: updated.utr_number,
        status: updated.status,
        match_source: "MANUAL",
      });

      return updated;
    });
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    handleDbError(err);
  }
}

export async function reconcileOrdersFromCsv(
  adminId: number,
  isPrivileged: boolean,
  input: ReconcileCsvInput,
) {
  const [upiAcc] = await db
    .select()
    .from(upiAccounts)
    .where(eq(upiAccounts.upi_code, input.upi_code))
    .limit(1);

  if (!upiAcc) {
    throw new WorkshopServiceError("UPI account not found", 404, "UPI_NOT_FOUND");
  }

  if (!isPrivileged && upiAcc.owner_admin_id !== adminId) {
    throw new WorkshopServiceError(
      "You can only reconcile CSV statements for your own UPI QR account",
      403,
      "FORBIDDEN",
    );
  }

  const parsedResult = parseBankCsvRows(input.csv_text);
  if (parsedResult.error) {
    throw new WorkshopServiceError(parsedResult.error, 400, "INVALID_CSV");
  }

  const executeReconcile = async (tx: DbExecutor) => {
    const relevantOrders = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.assigned_upi_code, input.upi_code), ne(orders.status, "REJECTED")));

    const orderByUtr = new Map<string, typeof relevantOrders[number]>();
    for (const ord of relevantOrders) {
      orderByUtr.set(ord.utr_number, ord);
    }

    const negativeUtrSet = new Set(parsedResult.conflicting_utrs);
    const mismatchOrderIds = new Set<string>();

    const matched: Array<{
      order_id: string;
      pass_code: string;
      utr_number: string;
      amount_paise: number;
      buyer_name: string;
      row_number: number;
    }> = [];
    const amount_mismatch: Array<{
      order_id: string;
      pass_code: string;
      utr_number: string;
      expected_paise: number;
      csv_amount_paise: number;
      row_number: number;
    }> = [];
    const already_approved: Array<{
      order_id: string;
      pass_code: string;
      utr_number: string;
      row_number: number;
    }> = [];
    const unmatched_csv_rows: Array<{
      row_number: number;
      utr_number: string;
      amount_paise: number;
    }> = [];

    const seenMatchedIds = new Set<string>();

    for (const row of parsedResult.parsed) {
      const ord = orderByUtr.get(row.utr_number);
      if (!ord) {
        unmatched_csv_rows.push(row);
        continue;
      }
      if (ord.status === "APPROVED") {
        already_approved.push({
          order_id: ord.id,
          pass_code: ord.pass_code,
          utr_number: ord.utr_number,
          row_number: row.row_number,
        });
        continue;
      }
      if (ord.amount_paise !== row.amount_paise || negativeUtrSet.has(row.utr_number)) {
        mismatchOrderIds.add(ord.id);
        amount_mismatch.push({
          order_id: ord.id,
          pass_code: ord.pass_code,
          utr_number: ord.utr_number,
          expected_paise: ord.amount_paise,
          csv_amount_paise: row.amount_paise,
          row_number: row.row_number,
        });
        continue;
      }
      if (!seenMatchedIds.has(ord.id)) {
        seenMatchedIds.add(ord.id);
        matched.push({
          order_id: ord.id,
          pass_code: ord.pass_code,
          utr_number: ord.utr_number,
          amount_paise: ord.amount_paise,
          buyer_name: ord.buyer_name,
          row_number: row.row_number,
        });
      }
    }

    // Never auto-approve any order whose UTR also had a mismatched or negative/reversal row
    const safeMatched = matched.filter((m) => !mismatchOrderIds.has(m.order_id));

    let approvedCount = 0;
    if (input.mode === "commit" && safeMatched.length > 0) {
      const now = await getServerNow(tx);
      const ids = safeMatched.map((m) => m.order_id);
      const updatedRows = await tx
        .update(orders)
        .set({
          status: "APPROVED",
          reviewed_by: adminId,
          reviewed_at: now,
          match_source: "CSV_AUTO",
          rejection_reason: null,
        })
        .where(and(inArray(orders.id, ids), eq(orders.status, "PENDING")))
        .returning({ id: orders.id });
      approvedCount = updatedRows.length;
      invalidatePublicWorkshopCache();
      logWorkshopEvent("info", "admin_csv_reconcile_commit", {
        admin_id: adminId,
        upi_code: input.upi_code,
        approved_count: approvedCount,
        amount_mismatch_count: amount_mismatch.length,
        conflicting_utrs_count: parsedResult.conflicting_utrs.length,
      });
    }

    return {
      mode: input.mode,
      upi_code: input.upi_code,
      parsed_rows: parsedResult.parsed.length,
      skipped_rows: parsedResult.skipped_rows,
      approved_count: approvedCount,
      matched: safeMatched,
      amount_mismatch,
      already_approved,
      unmatched_csv_rows,
    };
  };

  try {
    if (input.mode === "commit") {
      return await db.transaction(executeReconcile);
    }
    return await executeReconcile(db);
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    handleDbError(err);
  }
}

export async function listUpiPool(adminId: number, isPrivileged: boolean) {
  // Single parallel wave (1 RTT instead of 5 sequential RTTs); combines 24h load + all-time linked count in one scan
  const ownerFilter = isPrivileged
    ? sql``
    : sql`AND assigned_upi_code IN (SELECT upi_code FROM upi_accounts WHERE owner_admin_id = ${adminId}::bigint)`;

  const [accounts, orderAggRes, holdAggRes] = await Promise.all([
    db
      .select({
        id: upiAccounts.id,
        upi_code: upiAccounts.upi_code,
        owner_name: upiAccounts.owner_name,
        owner_admin_id: upiAccounts.owner_admin_id,
        owner_admin_email: admins.email,
        upi_id: upiAccounts.upi_id,
        qr_image_url: upiAccounts.qr_image_url,
        channel: upiAccounts.channel,
        daily_txn_cap: upiAccounts.daily_txn_cap,
        daily_amount_cap_paise: upiAccounts.daily_amount_cap_paise,
        status: upiAccounts.status,
        created_at: upiAccounts.created_at,
        updated_at: upiAccounts.updated_at,
      })
      .from(upiAccounts)
      .leftJoin(admins, eq(upiAccounts.owner_admin_id, admins.admin_id))
      .where(isPrivileged ? undefined : eq(upiAccounts.owner_admin_id, adminId))
      .orderBy(asc(upiAccounts.id)),
    db.execute(sql`
      SELECT
        assigned_upi_code AS upi_code,
        count(*)::int AS linked_orders_count,
        count(*) FILTER (WHERE status = 'APPROVED' AND created_at > NOW() - interval '24 hours')::int AS approved_24h,
        count(*) FILTER (WHERE status = 'PENDING' AND created_at > NOW() - interval '24 hours')::int AS pending_24h,
        COALESCE(sum(amount_paise) FILTER (WHERE status = 'APPROVED' AND created_at > NOW() - interval '24 hours'), 0)::bigint AS approved_amount_24h_paise,
        COALESCE(sum(amount_paise) FILTER (WHERE status = 'PENDING' AND created_at > NOW() - interval '24 hours'), 0)::bigint AS pending_amount_24h_paise
      FROM orders
      WHERE true ${ownerFilter}
      GROUP BY assigned_upi_code
    `),
    db.execute(sql`
      SELECT
        assigned_upi_code AS upi_code,
        count(*)::int AS active_holds,
        COALESCE(sum(expected_amount_paise), 0)::bigint AS active_hold_amount_paise
      FROM payment_intents
      WHERE state = 'HOLD'
        AND expires_at > NOW()
        AND assigned_upi_code IS NOT NULL
        ${ownerFilter}
      GROUP BY assigned_upi_code
    `),
  ]);

  const orderAggMap = new Map<
    string,
    {
      linked_orders_count: number;
      approved_24h: number;
      pending_24h: number;
      approved_amount_24h_paise: number;
      pending_amount_24h_paise: number;
    }
  >();
  for (const r of orderAggRes.rows as Array<Record<string, any>>) {
    orderAggMap.set(String(r.upi_code), {
      linked_orders_count: Number(r.linked_orders_count) || 0,
      approved_24h: Number(r.approved_24h) || 0,
      pending_24h: Number(r.pending_24h) || 0,
      approved_amount_24h_paise: Number(r.approved_amount_24h_paise) || 0,
      pending_amount_24h_paise: Number(r.pending_amount_24h_paise) || 0,
    });
  }

  const holdAggMap = new Map<string, { active_holds: number; active_hold_amount_paise: number }>();
  for (const r of holdAggRes.rows as Array<Record<string, any>>) {
    holdAggMap.set(String(r.upi_code), {
      active_holds: Number(r.active_holds) || 0,
      active_hold_amount_paise: Number(r.active_hold_amount_paise) || 0,
    });
  }

  return accounts.map((acc) => {
    const o = orderAggMap.get(acc.upi_code);
    const h = holdAggMap.get(acc.upi_code);
    const approved24h = o?.approved_24h ?? 0;
    const pending24h = o?.pending_24h ?? 0;
    const activeHolds = h?.active_holds ?? 0;
    return {
      ...acc,
      approved_24h: approved24h,
      pending_24h: pending24h,
      active_holds: activeHolds,
      txn_load_24h: approved24h + pending24h + activeHolds,
      amount_load_24h_paise:
        (o?.approved_amount_24h_paise ?? 0) +
        (o?.pending_amount_24h_paise ?? 0) +
        (h?.active_hold_amount_paise ?? 0),
      linked_orders_count: o?.linked_orders_count ?? 0,
    };
  });
}

export async function createUpiAccount(
  adminId: number,
  isPrivileged: boolean,
  input: CreateUpiAccountInput,
) {
  if (!isPrivileged) {
    throw new WorkshopServiceError(
      "Only privileged admins can add new QR accounts to the pool",
      403,
      "FORBIDDEN",
    );
  }

  try {
    const [created] = await db
      .insert(upiAccounts)
      .values({
        upi_code: input.upi_code.trim(),
        owner_name: input.owner_name.trim(),
        owner_admin_id: input.owner_admin_id ?? adminId,
        upi_id: input.upi_id.trim(),
        qr_image_url: input.qr_image_url.trim(),
        channel: input.channel,
        daily_txn_cap: input.daily_txn_cap,
        daily_amount_cap_paise: input.daily_amount_cap_paise,
        status: input.status,
      })
      .returning();

    return created;
  } catch (err) {
    const { code } = getPgErrorMeta(err);
    if (code === "23505") {
      throw new WorkshopServiceError(
        `UPI code '${input.upi_code}' already exists`,
        409,
        "DUPLICATE_UPI_CODE",
      );
    }
    handleDbError(err);
  }
}

export async function updateUpiAccount(
  adminId: number,
  isPrivileged: boolean,
  upiCode: string,
  input: UpdateUpiAccountInput,
) {
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(upiAccounts)
        .where(eq(upiAccounts.upi_code, upiCode))
        .for("update");

      if (!existing) {
        throw new WorkshopServiceError("UPI account not found", 404, "UPI_NOT_FOUND");
      }

      if (!isPrivileged && existing.owner_admin_id !== adminId) {
        throw new WorkshopServiceError(
          "You can only modify your own UPI QR account",
          403,
          "FORBIDDEN",
        );
      }

      if (!isPrivileged) {
        const sensitiveFieldAttempt =
          input.owner_admin_id !== undefined ||
          input.owner_name !== undefined ||
          input.upi_id !== undefined ||
          input.qr_image_url !== undefined ||
          input.channel !== undefined ||
          input.daily_txn_cap !== undefined ||
          input.daily_amount_cap_paise !== undefined;

        if (sensitiveFieldAttempt) {
          throw new WorkshopServiceError(
            "Only privileged admins can modify QR payment details, limits, channel, or ownership",
            403,
            "FORBIDDEN",
          );
        }

        if (
          input.status !== undefined &&
          (existing.status === "EMERGENCY_DISABLED" ||
            existing.status === "ARCHIVED" ||
            (input.status !== "PAUSED" && input.status !== "EXHAUSTED"))
        ) {
          throw new WorkshopServiceError(
            "Only privileged admins can re-enable, archive, or restore QR accounts",
            403,
            "FORBIDDEN",
          );
        }
      }

      const now = await getServerNow(tx);

      const [updated] = await tx
        .update(upiAccounts)
        .set({
          ...(input.owner_name !== undefined ? { owner_name: input.owner_name.trim() } : {}),
          ...(input.owner_admin_id !== undefined ? { owner_admin_id: input.owner_admin_id } : {}),
          ...(input.upi_id !== undefined ? { upi_id: input.upi_id.trim() } : {}),
          ...(input.qr_image_url !== undefined ? { qr_image_url: input.qr_image_url.trim() } : {}),
          ...(input.channel !== undefined ? { channel: input.channel } : {}),
          ...(input.daily_txn_cap !== undefined ? { daily_txn_cap: input.daily_txn_cap } : {}),
          ...(input.daily_amount_cap_paise !== undefined
            ? { daily_amount_cap_paise: input.daily_amount_cap_paise }
            : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updated_at: now,
        })
        .where(eq(upiAccounts.upi_code, upiCode))
        .returning();

      let affectedActiveHolds = 0;
      if (input.status === "EMERGENCY_DISABLED") {
        const holds = await tx
          .select({ id: paymentIntents.id })
          .from(paymentIntents)
          .where(
            and(
              eq(paymentIntents.assigned_upi_code, upiCode),
              eq(paymentIntents.state, "HOLD"),
              gt(paymentIntents.expires_at, now),
            ),
          );
        affectedActiveHolds = holds.length;
      }

      logWorkshopEvent(
        input.status === "EMERGENCY_DISABLED" ? "warn" : "info",
        "qr_status_updated",
        {
          admin_id: adminId,
          upi_code: upiCode,
          status: updated.status,
          affected_active_holds: affectedActiveHolds,
        },
      );

      return { account: updated, affected_active_holds: affectedActiveHolds };
    });
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    handleDbError(err);
  }
}

export async function emergencyRemoveUpiAccount(
  adminId: number,
  isPrivileged: boolean,
  upiCode: string,
) {
  // Consistent with PATCH restore rules: only privileged admins may delete or emergency-disable QRs
  if (!isPrivileged) {
    logWorkshopEvent("warn", "emergency_remove_forbidden", {
      admin_id: adminId,
      upi_code: upiCode,
    });
    throw new WorkshopServiceError(
      "Only privileged admins can delete or emergency-disable UPI QR accounts",
      403,
      "FORBIDDEN",
    );
  }

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(upiAccounts)
        .where(eq(upiAccounts.upi_code, upiCode))
        .for("update");

      if (!existing) {
        throw new WorkshopServiceError("UPI account not found", 404, "UPI_NOT_FOUND");
      }

      const now = await getServerNow(tx);

      const [linkedRow] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(orders)
        .where(eq(orders.assigned_upi_code, upiCode));

      const linkedOrders = Number(linkedRow?.total) || 0;

      const activeHolds = await tx
        .select({ id: paymentIntents.id })
        .from(paymentIntents)
        .where(
          and(
            eq(paymentIntents.assigned_upi_code, upiCode),
            eq(paymentIntents.state, "HOLD"),
            gt(paymentIntents.expires_at, now),
          ),
        );

      if (linkedOrders === 0) {
        try {
          // Wrap DELETE in a SAVEPOINT so a concurrent PG 23503 (ON DELETE RESTRICT)
          // rolls back cleanly without aborting the outer transaction (prevents 25P02!).
          await tx.transaction(async (sp) => {
            await sp.delete(upiAccounts).where(eq(upiAccounts.upi_code, upiCode));
          });
          logWorkshopEvent("warn", "qr_emergency_deleted", {
            admin_id: adminId,
            upi_code: upiCode,
            linked_orders: 0,
            affected_active_holds: activeHolds.length,
          });
          return {
            action: "DELETED" as const,
            upi_code: upiCode,
            linked_orders: 0,
            affected_active_holds: activeHolds.length,
          };
        } catch (deleteErr) {
          const { code } = getPgErrorMeta(deleteErr);
          if (code !== "23503") throw deleteErr;
        }
      }

      // Preserve 100% of historical orders: mark EMERGENCY_DISABLED
      await tx
        .update(upiAccounts)
        .set({ status: "EMERGENCY_DISABLED", updated_at: now })
        .where(eq(upiAccounts.upi_code, upiCode));

      logWorkshopEvent("warn", "qr_emergency_disabled", {
        admin_id: adminId,
        upi_code: upiCode,
        linked_orders: Math.max(linkedOrders, 1),
        affected_active_holds: activeHolds.length,
      });

      return {
        action: "EMERGENCY_DISABLED" as const,
        upi_code: upiCode,
        linked_orders: Math.max(linkedOrders, 1),
        affected_active_holds: activeHolds.length,
      };
    });
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    handleDbError(err);
  }
}

// ── 4. SUPERADMIN WORKSHOP CATALOG CRUD ──────────────────────────────────────

export async function listManagedWorkshops(adminId: number, isPrivileged: boolean) {
  if (!isPrivileged) {
    logWorkshopEvent("warn", "workshop_manage_forbidden", { admin_id: adminId });
    throw new WorkshopServiceError(
      "Only superadmins can manage workshop listings",
      403,
      "FORBIDDEN",
    );
  }

  // Single CTE query: returns all DRAFT/OPEN/CLOSED workshops with live occupied + all-time linked order counts
  const result = await db.execute(sql`
    WITH att_counts AS (
      SELECT
        oa.workshop_id,
        count(*)::int AS linked_attendee_rows,
        count(*) FILTER (WHERE o.status IN ('PENDING', 'APPROVED'))::int AS committed_seats
      FROM order_attendees oa
      INNER JOIN orders o ON o.id = oa.order_id
      GROUP BY oa.workshop_id
    ),
    hold_counts AS (
      SELECT
        (att->>'workshop_id')::int AS workshop_id,
        count(*)::int AS active_holds
      FROM payment_intents pi
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pi.order_draft_json->'attendees', '[]'::jsonb)) AS att
      WHERE pi.state = 'HOLD'
        AND pi.expires_at > NOW()
        AND (att->>'workshop_id') ~ '^[0-9]+$'
      GROUP BY (att->>'workshop_id')::int
    )
    SELECT
      w.id, w.slug, w.title, w.subtitle, w.description, w.format, w.difficulty,
      w.banner_url, w.perks_json, w.syllabus_json, w.prerequisites_json,
      w.speaker_json, w.policies_json, w.coordinators_json,
      w.date::text AS date, w.start_time::text AS start_time, w.end_time::text AS end_time,
      w.venue, w.fee_paise, w.capacity, w.status, w.created_at, w.updated_at,
      COALESCE(ac.committed_seats, 0)::int AS committed_seats,
      COALESCE(hc.active_holds, 0)::int AS active_hold_seats,
      (COALESCE(ac.committed_seats, 0) + COALESCE(hc.active_holds, 0))::int AS occupied_seats,
      COALESCE(ac.linked_attendee_rows, 0)::int AS linked_attendee_rows
    FROM workshops w
    LEFT JOIN att_counts ac ON ac.workshop_id = w.id
    LEFT JOIN hold_counts hc ON hc.workshop_id = w.id
    ORDER BY w.date ASC, w.start_time ASC, w.id ASC
  `);

  return (result.rows as Array<Record<string, any>>).map((row) => ({
    ...row,
    id: Number(row.id),
    fee_paise: Number(row.fee_paise) || 0,
    capacity: Number(row.capacity) || 0,
    committed_seats: Number(row.committed_seats) || 0,
    active_hold_seats: Number(row.active_hold_seats) || 0,
    occupied_seats: Number(row.occupied_seats) || 0,
    linked_attendee_rows: Number(row.linked_attendee_rows) || 0,
    perks_json: Array.isArray(row.perks_json) ? row.perks_json : [],
    syllabus_json: Array.isArray(row.syllabus_json) ? row.syllabus_json : [],
    prerequisites_json: Array.isArray(row.prerequisites_json) ? row.prerequisites_json : [],
    policies_json: Array.isArray(row.policies_json) ? row.policies_json : [],
    coordinators_json: Array.isArray(row.coordinators_json) ? row.coordinators_json : [],
  }));
}

export async function createWorkshop(
  adminId: number,
  isPrivileged: boolean,
  input: CreateWorkshopInput,
) {
  if (!isPrivileged) {
    throw new WorkshopServiceError(
      "Only superadmins can create workshops",
      403,
      "FORBIDDEN",
    );
  }

  if (input.end_time <= input.start_time) {
    throw new WorkshopServiceError(
      "End time must be after start time",
      400,
      "INVALID_TIME_RANGE",
    );
  }

  try {
    const [created] = await db
      .insert(workshops)
      .values({
        slug: input.slug,
        title: input.title,
        subtitle: input.subtitle?.trim() || null,
        description: input.description,
        format: input.format,
        difficulty: input.difficulty,
        banner_url: input.banner_url?.trim() || null,
        perks_json: input.perks_json,
        syllabus_json: input.syllabus_json,
        prerequisites_json: input.prerequisites_json,
        speaker_json: input.speaker_json ?? null,
        policies_json: input.policies_json,
        coordinators_json: input.coordinators_json,
        date: input.date,
        start_time: input.start_time,
        end_time: input.end_time,
        venue: input.venue,
        fee_paise: input.fee_paise,
        capacity: input.capacity,
        status: input.status,
      })
      .returning();

    invalidatePublicWorkshopCache();
    logWorkshopEvent("info", "workshop_created", {
      admin_id: adminId,
      workshop_id: created.id,
      slug: created.slug,
      status: created.status,
    });

    return {
      ...created,
      committed_seats: 0,
      active_hold_seats: 0,
      occupied_seats: 0,
      linked_attendee_rows: 0,
    };
  } catch (err) {
    const { code } = getPgErrorMeta(err);
    if (code === "23505") {
      throw new WorkshopServiceError(
        `A workshop with slug '${input.slug}' already exists`,
        409,
        "DUPLICATE_WORKSHOP_SLUG",
      );
    }
    handleDbError(err);
  }
}

export async function updateWorkshop(
  adminId: number,
  isPrivileged: boolean,
  workshopId: number,
  input: UpdateWorkshopInput,
) {
  if (!isPrivileged) {
    throw new WorkshopServiceError(
      "Only superadmins can edit workshops",
      403,
      "FORBIDDEN",
    );
  }

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(workshops)
        .where(eq(workshops.id, workshopId))
        .for("update");

      if (!existing) {
        throw new WorkshopServiceError("Workshop not found", 404, "WORKSHOP_NOT_FOUND");
      }

      const nextStart = input.start_time ?? existing.start_time;
      const nextEnd = input.end_time ?? existing.end_time;
      if (String(nextEnd) <= String(nextStart)) {
        throw new WorkshopServiceError(
          "End time must be after start time",
          400,
          "INVALID_TIME_RANGE",
        );
      }

      let committedSeats = 0;
      if (input.capacity !== undefined) {
        const [seatRow] = await tx
          .select({ cnt: sql<number>`count(*)::int` })
          .from(orderAttendees)
          .innerJoin(orders, eq(orderAttendees.order_id, orders.id))
          .where(
            and(
              eq(orderAttendees.workshop_id, workshopId),
              inArray(orders.status, ["PENDING", "APPROVED"]),
            ),
          );
        committedSeats = Number(seatRow?.cnt) || 0;
        if (input.capacity < committedSeats) {
          throw new WorkshopServiceError(
            `Capacity cannot be lower than ${committedSeats} already registered/pending seat(s)`,
            409,
            "CAPACITY_BELOW_OCCUPIED",
            { committed_seats: committedSeats },
          );
        }
      }

      const now = await getServerNow(tx);

      const [updated] = await tx
        .update(workshops)
        .set({
          ...(input.slug !== undefined ? { slug: input.slug } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.subtitle !== undefined ? { subtitle: input.subtitle?.trim() || null } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.format !== undefined ? { format: input.format } : {}),
          ...(input.difficulty !== undefined ? { difficulty: input.difficulty } : {}),
          ...(input.banner_url !== undefined ? { banner_url: input.banner_url?.trim() || null } : {}),
          ...(input.perks_json !== undefined ? { perks_json: input.perks_json } : {}),
          ...(input.syllabus_json !== undefined ? { syllabus_json: input.syllabus_json } : {}),
          ...(input.prerequisites_json !== undefined ? { prerequisites_json: input.prerequisites_json } : {}),
          ...(input.speaker_json !== undefined ? { speaker_json: input.speaker_json ?? null } : {}),
          ...(input.policies_json !== undefined ? { policies_json: input.policies_json } : {}),
          ...(input.coordinators_json !== undefined ? { coordinators_json: input.coordinators_json } : {}),
          ...(input.date !== undefined ? { date: input.date } : {}),
          ...(input.start_time !== undefined ? { start_time: input.start_time } : {}),
          ...(input.end_time !== undefined ? { end_time: input.end_time } : {}),
          ...(input.venue !== undefined ? { venue: input.venue } : {}),
          ...(input.fee_paise !== undefined ? { fee_paise: input.fee_paise } : {}),
          ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updated_at: now,
        })
        .where(eq(workshops.id, workshopId))
        .returning();

      invalidatePublicWorkshopCache();
      logWorkshopEvent("info", "workshop_updated", {
        admin_id: adminId,
        workshop_id: updated.id,
        slug: updated.slug,
        status: updated.status,
      });

      return updated;
    });
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    const { code } = getPgErrorMeta(err);
    if (code === "23505") {
      throw new WorkshopServiceError(
        `A workshop with slug '${input.slug}' already exists`,
        409,
        "DUPLICATE_WORKSHOP_SLUG",
      );
    }
    handleDbError(err);
  }
}

export async function deleteWorkshop(
  adminId: number,
  isPrivileged: boolean,
  workshopId: number,
) {
  if (!isPrivileged) {
    throw new WorkshopServiceError(
      "Only superadmins can delete workshops",
      403,
      "FORBIDDEN",
    );
  }

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: workshops.id, slug: workshops.slug, title: workshops.title })
        .from(workshops)
        .where(eq(workshops.id, workshopId))
        .for("update");

      if (!existing) {
        throw new WorkshopServiceError("Workshop not found", 404, "WORKSHOP_NOT_FOUND");
      }

      const [linkedRow] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(orderAttendees)
        .where(eq(orderAttendees.workshop_id, workshopId));

      const linkedRows = Number(linkedRow?.total) || 0;
      if (linkedRows > 0) {
        throw new WorkshopServiceError(
          `Cannot delete '${existing.title}' because ${linkedRows} attendee record(s) reference it. Set status to CLOSED instead to preserve history.`,
          409,
          "WORKSHOP_HAS_ORDERS",
          { linked_attendee_rows: linkedRows },
        );
      }

      const now = await getServerNow(tx);
      const activeHoldRes = await tx.execute(sql`
        SELECT count(*)::int AS cnt
        FROM payment_intents pi
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pi.order_draft_json->'attendees', '[]'::jsonb)) AS att
        WHERE pi.state = 'HOLD'
          AND pi.expires_at > ${now}
          AND (att->>'workshop_id') = ${String(workshopId)}
      `);
      const activeHoldSeats = Number((activeHoldRes.rows?.[0] as { cnt?: number } | undefined)?.cnt) || 0;
      if (activeHoldSeats > 0) {
        throw new WorkshopServiceError(
          `Cannot delete '${existing.title}' while ${activeHoldSeats} active checkout hold(s) are in progress. Set status to CLOSED instead.`,
          409,
          "WORKSHOP_HAS_ACTIVE_HOLDS",
          { active_hold_seats: activeHoldSeats },
        );
      }

      try {
        // SAVEPOINT prevents concurrent PG 23503 (ON DELETE RESTRICT) from poisoning outer tx (25P02)
        await tx.transaction(async (sp) => {
          await sp.delete(workshops).where(eq(workshops.id, workshopId));
        });
      } catch (deleteErr) {
        const { code } = getPgErrorMeta(deleteErr);
        if (code === "23503") {
          throw new WorkshopServiceError(
            `Cannot delete '${existing.title}' because an order now references it. Set status to CLOSED instead.`,
            409,
            "WORKSHOP_HAS_ORDERS",
          );
        }
        throw deleteErr;
      }

      invalidatePublicWorkshopCache();
      logWorkshopEvent("warn", "workshop_deleted", {
        admin_id: adminId,
        workshop_id: existing.id,
        slug: existing.slug,
      });

      return { deleted: true, id: existing.id, slug: existing.slug };
    });
  } catch (err) {
    if (err instanceof WorkshopServiceError) throw err;
    handleDbError(err);
  }
}
