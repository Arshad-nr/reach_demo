import "dotenv/config";
import crypto from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "../src/db/index";
import {
  orderAttendees,
  orders,
  paymentIntents,
  upiAccounts,
  users,
  workshops,
} from "../src/db/schema";
import {
  createPaymentIntent,
  emergencyRemoveUpiAccount,
  getPaymentIntentById,
  submitWorkshopOrder,
  WorkshopServiceError,
} from "../src/services/workshops/workshops.service";

const TAG = `stress-${Date.now()}`;
const STRESS_QR_CODES = ["STRESS_1", "STRESS_2", "STRESS_3", "STRESS_DEL0", "STRESS_DEL1"];

function getPgCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.cause?.code ?? e?.code;
}

async function main() {
  const createdUserIds: number[] = [];
  let stressWorkshopId: number | null = null;
  let adminPrivilegedId = 1;

  try {
    // 0. Grab a real privileged admin ID (or fallback to 1 for audit field)
    const adminRes = await pool.query(
      "SELECT admin_id FROM admins WHERE privileged = true ORDER BY admin_id LIMIT 1",
    );
    if (adminRes.rows[0]?.admin_id) {
      adminPrivilegedId = Number(adminRes.rows[0].admin_id);
    }

    // 1. Pause any existing ACTIVE QRs temporarily? NO — use dedicated channel 'ONSITE' so live ONLINE pool is 100% untouched!
    for (const code of ["STRESS_1", "STRESS_2", "STRESS_3"]) {
      await db
        .insert(upiAccounts)
        .values({
          upi_code: code,
          owner_name: `Stress Owner ${code}`,
          owner_admin_id: adminRes.rows[0]?.admin_id ? adminPrivilegedId : null,
          upi_id: `${code.toLowerCase()}@okaxis`,
          qr_image_url: "/csea-logo.png",
          channel: "ONSITE",
          daily_txn_cap: 5,
          daily_amount_cap_paise: 10_000_000,
          status: "ACTIVE",
        })
        .onConflictDoNothing({ target: upiAccounts.upi_code });
    }

    // Create 10-seat stress workshop
    const [ws] = await db
      .insert(workshops)
      .values({
        slug: TAG,
        title: `Stress Workshop ${TAG}`,
        description: "Temporary concurrency test workshop",
        format: "HANDS_ON",
        difficulty: "Intermediate",
        date: "2027-02-20",
        start_time: "09:00:00",
        end_time: "12:00:00",
        venue: "Stress Lab",
        fee_paise: 10000,
        capacity: 10,
        status: "OPEN",
      })
      .returning();
    stressWorkshopId = ws.id;

    // Create 50 distinct test users
    const userValues = Array.from({ length: 50 }, (_, i) => ({
      csea_code: `ST${String(i).padStart(4, "0")}`.slice(0, 6),
      register_number: `STREG${TAG}${i}`,
      full_name: `Stress User ${i}`,
      email: `${TAG}.${i}@example.test`,
      phone: `90000${String(10000 + i).slice(-5)}`,
      college: "CEG Stress Test",
      department: "CSE",
      year: 2,
      gender: "Other" as const,
      password_hash: "not-a-real-hash",
    }));

    const codePrefix = `${String.fromCharCode(65 + crypto.randomInt(0, 26))}${String.fromCharCode(65 + crypto.randomInt(0, 26))}`;
    const codeBase = crypto.randomInt(10, 98) * 100;
    const createdUsers = await db
      .insert(users)
      .values(
        userValues.map((u, i) => ({
          ...u,
          csea_code: `${codePrefix}${String(codeBase + i).padStart(4, "0")}`,
        })),
      )
      .returning({
        user_id: users.user_id,
        full_name: users.full_name,
        email: users.email,
        phone: users.phone,
        college: users.college,
      });

    for (const u of createdUsers) createdUserIds.push(u.user_id);

    // ── TEST A: 50 concurrent createPaymentIntent for 10 seats, 3 QRs cap 5 each (channel ONSITE) ──
    const startA = performance.now();
    const resultsA = await Promise.allSettled(
      createdUsers.map((u) =>
        createPaymentIntent(u.user_id, {
          workshop_ids: [stressWorkshopId!],
          attendees: [
            {
              workshop_id: stressWorkshopId!,
              attendee_name: u.full_name,
              attendee_email: u.email,
              attendee_phone: u.phone,
              college: u.college,
              is_self: true,
            },
          ],
          overlap_acknowledged: false,
          channel: "ONSITE",
        }),
      ),
    );
    const durationAMs = Math.round(performance.now() - startA);

    const successesA: Awaited<ReturnType<typeof createPaymentIntent>>[] = [];
    const errorCountsA: Record<string, number> = {};
    let deadlocksA = 0;

    for (const r of resultsA) {
      if (r.status === "fulfilled") {
        successesA.push(r.value);
      } else {
        const pgCode = getPgCode(r.reason);
        if (pgCode === "40P01") deadlocksA += 1;
        const key =
          r.reason instanceof WorkshopServiceError
            ? r.reason.code || `HTTP_${r.reason.statusCode}`
            : pgCode || r.reason?.message || "UNKNOWN";
        errorCountsA[key] = (errorCountsA[key] || 0) + 1;
      }
    }

    const qrDistribution: Record<string, number> = {};
    for (const s of successesA) {
      qrDistribution[s.upi_code] = (qrDistribution[s.upi_code] || 0) + 1;
    }

    const maxQrCount = Math.max(0, ...Object.values(qrDistribution));
    console.log(
      "TEST_A_RESULT=" +
        JSON.stringify({
          total: resultsA.length,
          succeeded: successesA.length,
          deadlocks_40P01: deadlocksA,
          duration_ms: durationAMs,
          qr_distribution: qrDistribution,
          max_qr_count: maxQrCount,
          error_counts: errorCountsA,
        }),
    );

    if (deadlocksA > 0) throw new Error(`Deadlocks detected in Test A: ${deadlocksA}`);
    if (successesA.length !== 10) {
      throw new Error(`Expected exactly 10 seat holds, got ${successesA.length}`);
    }
    if (maxQrCount > 5) {
      throw new Error(`QR daily_txn_cap=5 exceeded: max=${maxQrCount}`);
    }

    // ── TEST B1: 10 concurrent submitWorkshopOrder retries with SAME idempotency_key ──
    const targetIntent = successesA[0];
    const targetUser = createdUsers.find(
      (_, idx) => resultsA[idx].status === "fulfilled" && (resultsA[idx] as PromiseFulfilledResult<typeof targetIntent>).value.intent_id === targetIntent.intent_id,
    )!;
    const sharedIdempKey = crypto.randomUUID();
    const sharedUtrB1 = `7${String(Date.now()).slice(-11)}`;

    const startB1 = performance.now();
    const resultsB1 = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        submitWorkshopOrder(targetUser.user_id, {
          intent_id: targetIntent.intent_id,
          idempotency_key: sharedIdempKey,
          buyer_name: targetUser.full_name,
          buyer_email: targetUser.email,
          buyer_phone: targetUser.phone,
          sender_upi_id: "stress.buyer@okaxis",
          utr_number: sharedUtrB1,
        }),
      ),
    );
    const durationB1Ms = Math.round(performance.now() - startB1);

    const b1Fulfilled = resultsB1.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof submitWorkshopOrder>>> =>
        r.status === "fulfilled",
    );
    const b1Replays = b1Fulfilled.filter((r) => r.value.replayed).length;
    const b1Created = b1Fulfilled.filter((r) => !r.value.replayed).length;
    const b1PassCodes = new Set(b1Fulfilled.map((r) => r.value.order.pass_code));
    const b1Errors = resultsB1
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) => (r.reason instanceof WorkshopServiceError ? r.reason.code : String(r.reason)));

    console.log(
      "TEST_B1_IDEMPOTENCY=" +
        JSON.stringify({
          total: 10,
          created: b1Created,
          replayed: b1Replays,
          unique_pass_codes: b1PassCodes.size,
          errors: b1Errors,
          duration_ms: durationB1Ms,
        }),
    );

    if (b1Created !== 1 || b1Replays !== 9 || b1PassCodes.size !== 1) {
      throw new Error(`Idempotency test failed: created=${b1Created} replayed=${b1Replays} unique=${b1PassCodes.size}`);
    }

    // ── TEST B2: 5 concurrent submitWorkshopOrder from DIFFERENT users with SAME utr_number ──
    const utrContestPairs = successesA.slice(1, 6).map((intent) => {
      const idx = resultsA.findIndex(
        (r) => r.status === "fulfilled" && r.value.intent_id === intent.intent_id,
      );
      return { intent, user: createdUsers[idx] };
    });
    const contestedUtr = `8${String(Date.now()).slice(-11)}`;

    const startB2 = performance.now();
    const resultsB2 = await Promise.allSettled(
      utrContestPairs.map(({ intent, user }) =>
        submitWorkshopOrder(user.user_id, {
          intent_id: intent.intent_id,
          idempotency_key: crypto.randomUUID(),
          buyer_name: user.full_name,
          buyer_email: user.email,
          buyer_phone: user.phone,
          sender_upi_id: "contest@okaxis",
          utr_number: contestedUtr,
        }),
      ),
    );
    const durationB2Ms = Math.round(performance.now() - startB2);

    const b2Created = resultsB2.filter((r) => r.status === "fulfilled").length;
    const b2ErrorCounts: Record<string, number> = {};
    for (const r of resultsB2) {
      if (r.status === "rejected") {
        const key =
          r.reason instanceof WorkshopServiceError
            ? r.reason.code || `HTTP_${r.reason.statusCode}`
            : getPgCode(r.reason) || String(r.reason);
        b2ErrorCounts[key] = (b2ErrorCounts[key] || 0) + 1;
      }
    }

    console.log(
      "TEST_B2_UTR_RACE=" +
        JSON.stringify({
          total: 5,
          created: b2Created,
          error_counts: b2ErrorCounts,
          duration_ms: durationB2Ms,
        }),
    );

    if (b2Created !== 1 || b2ErrorCounts.DUPLICATE_UTR !== 4) {
      throw new Error(`UTR race test failed: created=${b2Created} errors=${JSON.stringify(b2ErrorCounts)}`);
    }

    // ── TEST C1: emergencyRemoveUpiAccount on QR with 0 orders + expired intent ──
    await db.insert(upiAccounts).values({
      upi_code: "STRESS_DEL0",
      owner_name: "Zero Order QR",
      owner_admin_id: adminRes.rows[0]?.admin_id ? adminPrivilegedId : null,
      upi_id: "del0@okaxis",
      qr_image_url: "/csea-logo.png",
      channel: "ONSITE",
      daily_txn_cap: 5,
      daily_amount_cap_paise: 100000,
      status: "PAUSED",
    });

    const [expiredIntent] = await db
      .insert(paymentIntents)
      .values({
        user_id: createdUsers[40].user_id,
        assigned_upi_code: "STRESS_DEL0",
        order_draft_json: {
          workshop_ids: [stressWorkshopId],
          attendees: [],
          overlap_acknowledged: false,
          applied_discount_rule_id: null,
          subtotal_paise: 10000,
          discount_paise: 0,
        },
        expected_amount_paise: 10000,
        channel: "ONSITE",
        excluded_upi_codes: [],
        expires_at: new Date(Date.now() - 30 * 60 * 1000),
        state: "EXPIRED",
      })
      .returning();

    const del0Result = await emergencyRemoveUpiAccount(adminPrivilegedId, true, "STRESS_DEL0");
    const [expiredAfterDelete] = await db
      .select({ assigned_upi_code: paymentIntents.assigned_upi_code })
      .from(paymentIntents)
      .where(eq(paymentIntents.id, expiredIntent.id));

    console.log(
      "TEST_C1_DELETE_ZERO_ORDERS=" +
        JSON.stringify({
          result: del0Result,
          expired_intent_upi_code_after: expiredAfterDelete?.assigned_upi_code,
        }),
    );

    if (del0Result.action !== "DELETED" || expiredAfterDelete?.assigned_upi_code !== null) {
      throw new Error("Expected DELETED and ON DELETE SET NULL on expired intent");
    }

    // ── TEST C2: emergencyRemoveUpiAccount on QR with >0 orders + active hold ──
    const targetQrWithOrder = targetIntent.upi_code;
    const beforeOrdersCountRes = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(orders)
      .where(eq(orders.assigned_upi_code, targetQrWithOrder));
    const beforeOrdersCount = Number(beforeOrdersCountRes[0]?.total) || 0;

    // Pick an unsubmitted active hold on that QR (if any) to verify QR_DISABLED recovery
    const activeHoldOnQr = successesA.find(
      (s) => s.upi_code === targetQrWithOrder && s.intent_id !== targetIntent.intent_id,
    );

    const del1Result = await emergencyRemoveUpiAccount(
      adminPrivilegedId,
      true,
      targetQrWithOrder,
    );

    const afterOrdersCountRes = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(orders)
      .where(eq(orders.assigned_upi_code, targetQrWithOrder));
    const afterOrdersCount = Number(afterOrdersCountRes[0]?.total) || 0;

    let holdCheckState: string | null = null;
    let holdCheckUpiId: string | null = "not-checked";
    if (activeHoldOnQr) {
      const idx = resultsA.findIndex(
        (r) => r.status === "fulfilled" && r.value.intent_id === activeHoldOnQr.intent_id,
      );
      const st = await getPaymentIntentById(createdUsers[idx].user_id, activeHoldOnQr.intent_id);
      holdCheckState = st.state;
      holdCheckUpiId = st.upi_id;
    }

    console.log(
      "TEST_C2_EMERGENCY_DISABLED=" +
        JSON.stringify({
          result: del1Result,
          orders_before: beforeOrdersCount,
          orders_after: afterOrdersCount,
          active_hold_recovery_state: holdCheckState,
          active_hold_upi_id_after: holdCheckUpiId,
        }),
    );

    if (
      del1Result.action !== "EMERGENCY_DISABLED" ||
      beforeOrdersCount !== afterOrdersCount ||
      afterOrdersCount < 1
    ) {
      throw new Error("Emergency disable failed to preserve orders");
    }
    if (activeHoldOnQr && (holdCheckState !== "QR_DISABLED" || holdCheckUpiId !== null)) {
      throw new Error(`Active hold recovery unexpected: state=${holdCheckState} upi_id=${holdCheckUpiId}`);
    }

    // ── TEST C3: Verify non-privileged admin gets 403 on emergencyRemoveUpiAccount ──
    let nonPrivDenied = false;
    try {
      await emergencyRemoveUpiAccount(999999, false, targetQrWithOrder);
    } catch (err) {
      if (err instanceof WorkshopServiceError && err.statusCode === 403) {
        nonPrivDenied = true;
      }
    }
    console.log("TEST_C3_NON_PRIV_DENIED=" + nonPrivDenied);
    if (!nonPrivDenied) throw new Error("Non-privileged admin was NOT blocked on emergencyRemoveUpiAccount");

    console.log("ALL_STRESS_TESTS_PASSED=true");
  } finally {
    // Thorough cleanup of all synthetic rows
    if (createdUserIds.length > 0) {
      const ordRows = await db
        .select({ id: orders.id })
        .from(orders)
        .where(inArray(orders.user_id, createdUserIds));
      const ordIds = ordRows.map((o) => o.id);
      if (ordIds.length > 0) {
        await db.delete(orderAttendees).where(inArray(orderAttendees.order_id, ordIds));
        await db.delete(orders).where(inArray(orders.id, ordIds));
      }
      await db.delete(paymentIntents).where(inArray(paymentIntents.user_id, createdUserIds));
      await db.delete(users).where(inArray(users.user_id, createdUserIds));
    }
    if (stressWorkshopId != null) {
      await db.delete(workshops).where(eq(workshops.id, stressWorkshopId));
    }
    await db.delete(upiAccounts).where(inArray(upiAccounts.upi_code, STRESS_QR_CODES));
    await pool.end();
  }
}

main().catch((err) => {
  console.error("STRESS_TEST_FAILED:", err);
  process.exitCode = 1;
});
