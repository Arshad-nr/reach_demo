import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import app from "../src/app";
import { signToken } from "../src/utils/jwt";
import {
  calculatePricing,
  detectWorkshopOverlaps,
  emptyLoad,
  parseBankCsvRows,
  parseRupeesToPaise,
  isNegativeOrDebitAmount,
  selectOptimalUpiAccount,
  workshopsOverlap,
  type DiscountRuleRecord,
  type SchedulableWorkshop,
  type UpiAccountCandidate,
  type UpiLoadSnapshot,
} from "../src/services/workshops/workshop.logic";
import {
  checkSwitchQrRateLimit,
  resetSwitchQrRateLimits,
} from "../src/services/workshops/workshops.service";
import {
  createWorkshopSchema,
  isSafeExternalUrl,
  isSafeQrImageUrl,
  updateWorkshopSchema,
} from "../src/validators/workshops.validator";

const wsA: SchedulableWorkshop = {
  id: 1,
  title: "Applied GenAI Lab",
  date: "2027-02-12",
  start_time: "09:30:00",
  end_time: "12:30:00",
  fee_paise: 50000,
};

const wsB: SchedulableWorkshop = {
  id: 2,
  title: "Kubernetes Deep Dive",
  date: "2027-02-12",
  start_time: "11:00:00",
  end_time: "14:00:00",
  fee_paise: 60000,
};

const wsC: SchedulableWorkshop = {
  id: 3,
  title: "Rust Systems Track",
  date: "2027-02-12",
  start_time: "12:30:00",
  end_time: "15:30:00",
  fee_paise: 45000,
};

const wsNextDay: SchedulableWorkshop = {
  id: 4,
  title: "CTF Forensics",
  date: "2027-02-13",
  start_time: "09:30:00",
  end_time: "12:30:00",
  fee_paise: 40000,
};

describe("Workshop pure logic", () => {
  it("detects overlapping timings and ignores adjacent or different-day sessions", () => {
    assert.equal(workshopsOverlap(wsA, wsB), true);
    assert.equal(workshopsOverlap(wsA, wsC), false); // 12:30 boundary is non-overlapping
    assert.equal(workshopsOverlap(wsA, wsNextDay), false);

    const overlaps = detectWorkshopOverlaps([wsA, wsB, wsC, wsNextDay]);
    // wsA (09:30-12:30) overlaps wsB (11:00-14:00); wsB overlaps wsC (12:30-15:30); wsA does NOT overlap wsC
    assert.equal(overlaps.length, 2);
    assert.deepEqual(
      overlaps.map((p) => [p.workshop_a_id, p.workshop_b_id]),
      [
        [1, 2],
        [2, 3],
      ],
    );
  });

  it("calculates server-side pricing with GROUP_SEATS only and ignores COMBO_WORKSHOPS", () => {
    const rules: DiscountRuleRecord[] = [
      {
        id: 10,
        name: "Any 2 Combo @ 899 (legacy)",
        rule_type: "COMBO_WORKSHOPS",
        min_qty: 2,
        applicable_workshop_ids: [],
        discount_paise: null,
        fixed_bundle_price_paise: 89900,
        is_active: true,
      },
      {
        id: 11,
        name: "Group of 3 save 150",
        rule_type: "GROUP_SEATS",
        min_qty: 3,
        applicable_workshop_ids: [1],
        discount_paise: 15000,
        fixed_bundle_price_paise: null,
        is_active: true,
      },
    ];

    // Legacy COMBO_WORKSHOPS rule is ignored
    const comboRes = calculatePricing(
      [wsA, wsB],
      [
        { workshop_id: 1, attendee_email: "a@ceg.edu", attendee_phone: "9876543210" },
        { workshop_id: 2, attendee_email: "a@ceg.edu", attendee_phone: "+91 9876543210" },
      ],
      rules,
    );
    assert.equal(comboRes.subtotal_paise, 110000);
    assert.equal(comboRes.discount_paise, 0);
    assert.equal(comboRes.total_paise, 110000);
    assert.equal(comboRes.applied_rule, null);

    // GROUP_SEATS applies per single workshop
    const groupRes = calculatePricing(
      [wsA],
      [
        { workshop_id: 1, attendee_email: "a@ceg.edu", attendee_phone: "9876543210" },
        { workshop_id: 1, attendee_email: "b@ceg.edu", attendee_phone: "9876543211" },
        { workshop_id: 1, attendee_email: "c@ceg.edu", attendee_phone: "9876543212" },
      ],
      rules,
    );
    assert.equal(groupRes.subtotal_paise, 150000);
    assert.equal(groupRes.discount_paise, 15000);
    assert.equal(groupRes.total_paise, 135000);
    assert.equal(groupRes.applied_rule?.id, 11);
  });

  it("selects lowest-ratio active UPI QR respecting rolling txn cap, amount cap, channel, and exclusions", () => {
    const candidates: UpiAccountCandidate[] = [
      {
        id: 1,
        upi_code: "1",
        owner_name: "Jason",
        owner_admin_id: 10,
        upi_id: "jason@okaxis",
        qr_image_url: "/qr/1.png",
        channel: "ONLINE",
        daily_txn_cap: 10,
        daily_amount_cap_paise: 100000,
        status: "ACTIVE",
      },
      {
        id: 2,
        upi_code: "2",
        owner_name: "Roopa",
        owner_admin_id: 11,
        upi_id: "roopa@okaxis",
        qr_image_url: "/qr/2.png",
        channel: "BOTH",
        daily_txn_cap: 20,
        daily_amount_cap_paise: 400000,
        status: "ACTIVE",
      },
      {
        id: 3,
        upi_code: "3",
        owner_name: "Desk",
        owner_admin_id: 12,
        upi_id: "desk@okaxis",
        qr_image_url: "/qr/3.png",
        channel: "ONSITE",
        daily_txn_cap: 50,
        daily_amount_cap_paise: 1000000,
        status: "ACTIVE",
      },
      {
        id: 4,
        upi_code: "4",
        owner_name: "Disabled",
        owner_admin_id: 13,
        upi_id: "old@okaxis",
        qr_image_url: "/qr/4.png",
        channel: "ONLINE",
        daily_txn_cap: 50,
        daily_amount_cap_paise: 1000000,
        status: "EMERGENCY_DISABLED",
      },
    ];

    const loads = new Map<string, UpiLoadSnapshot>([
      [
        "1",
        {
          ...emptyLoad(),
          approved_24h: 3,
          pending_24h: 1,
          active_holds: 1, // 5/10 = 0.50
          approved_amount_24h_paise: 50000,
        },
      ],
      [
        "2",
        {
          ...emptyLoad(),
          approved_24h: 4,
          pending_24h: 2, // 6/20 = 0.30
          approved_amount_24h_paise: 120000,
        },
      ],
    ]);

    // QR 2 wins due to lower ratio (0.30 vs 0.50)
    const picked = selectOptimalUpiAccount(candidates, loads, 50000, [], "ONLINE");
    assert.equal(picked?.upi_code, "2");

    // Excluding QR 2 routes to QR 1 if within amount cap
    const backup = selectOptimalUpiAccount(candidates, loads, 50000, ["2"], "ONLINE");
    assert.equal(backup?.upi_code, "1");

    // If amount exceeds QR 1's remaining daily_amount_cap_paise (50000 left), returns null
    const overAmount = selectOptimalUpiAccount(candidates, loads, 60000, ["2"], "ONLINE");
    assert.equal(overAmount, null);

    // ONSITE prefers channel BOTH/ONSITE; QR 3 has 0/50 = 0.0
    const onsite = selectOptimalUpiAccount(candidates, loads, 50000, [], "ONSITE");
    assert.equal(onsite?.upi_code, "3");
  });

  it("parses rupee amounts to paise precisely and handles RFC-4180 bank CSV rows", () => {
    assert.equal(parseRupeesToPaise("₹1,250.50"), 125050);
    assert.equal(parseRupeesToPaise("499"), 49900);
    assert.equal(parseRupeesToPaise("19.99"), 1999);
    assert.equal(parseRupeesToPaise("abc"), null);
    assert.equal(isNegativeOrDebitAmount("₹-500"), true);
    assert.equal(isNegativeOrDebitAmount("Rs.-500"), true);
    assert.equal(isNegativeOrDebitAmount("(500.00)"), true);
    assert.equal(isNegativeOrDebitAmount("500.00 DR"), true);
    assert.equal(isNegativeOrDebitAmount("-₹500"), true);
    assert.equal(isNegativeOrDebitAmount("500.00"), false);

    const reversalCsv = [
      "Date,UTR,Credit Amount",
      "2027-02-10,600000000001,₹-500",
      "2027-02-10,600000000002,Rs.-500",
      '2027-02-10,600000000003,"(500.00)"',
      "2027-02-10,600000000004,500.00 DR",
      "2027-02-10,600000000005,-500.00",
    ].join("\n");
    const revResult = parseBankCsvRows(reversalCsv);
    assert.equal(revResult.parsed.length, 0);
    assert.equal(revResult.skipped_rows, 5);
    assert.deepEqual(revResult.conflicting_utrs.sort(), [
      "600000000001",
      "600000000002",
      "600000000003",
      "600000000004",
      "600000000005",
    ]);

    const csv = [
      '\uFEFFDate,Narration,"Credit Amount",UTR',
      '2027-02-10,"UPI/CR/412345678901/ARUN","₹1,000.00",""',
      '2027-02-10,"Workshop Fee","500.50","512345678902"',
      '2027-02-10,"Bad row","notanumber","123"',
    ].join("\r\n");

    const result = parseBankCsvRows(csv);
    assert.equal(result.error, undefined);
    assert.equal(result.parsed.length, 2);
    assert.equal(result.skipped_rows, 1);
    assert.deepEqual(result.parsed[0], {
      row_number: 2,
      utr_number: "412345678901",
      amount_paise: 100000,
    });
    assert.deepEqual(result.parsed[1], {
      row_number: 3,
      utr_number: "512345678902",
      amount_paise: 50050,
    });
  });

  it("validates safe QR image URLs and enforces switch-QR per-user rate limit", () => {
    assert.equal(isSafeQrImageUrl("https://cdn.example.com/qr.png"), true);
    assert.equal(
      isSafeQrImageUrl("https://firebasestorage.googleapis.com/v0/b/app/o/qr%2Fupi-1.png?alt=media"),
      true,
    );
    assert.equal(isSafeQrImageUrl("/qr/upi-1.png"), true);
    assert.equal(isSafeQrImageUrl("/qr/..%2Fsecret.png"), false);
    assert.equal(isSafeQrImageUrl("https://evil.example/qr%252f..%252fx.png"), false);
    assert.equal(isSafeQrImageUrl("https://evil.example/qr%2F..%2Fsecret.png"), false);
    assert.equal(isSafeQrImageUrl("https://user:pass@evil.example/qr.png"), false);
    assert.equal(isSafeQrImageUrl("javascript:alert(1)"), false);
    assert.equal(isSafeQrImageUrl("//evil.example/qr.png"), false);

    resetSwitchQrRateLimits();
    for (let i = 0; i < 5; i += 1) {
      assert.equal(checkSwitchQrRateLimit(99, 1_000_000 + i * 1000), true);
    }
    assert.equal(checkSwitchQrRateLimit(99, 1_006_000), false);
    // Different user is unaffected
    assert.equal(checkSwitchQrRateLimit(100, 1_006_000), true);
    // Window reset after 15 minutes
    assert.equal(checkSwitchQrRateLimit(99, 1_000_000 + 16 * 60 * 1000), true);
  });
});

describe("Workshop HTTP auth, role, validation, and CORS guards", () => {
  const userToken = signToken({ user_id: 42, email: "student@ceg.edu", role: "user" });
  const adminToken = signToken({
    admin_id: 7,
    email: "coord@ceg.edu",
    role: "admin",
    privileged: false,
  });

  beforeEach(() => {
    resetSwitchQrRateLimits();
  });

  it("allows CORS from localhost:5173 and 127.0.0.1:5173", async () => {
    const res1 = await request(app)
      .get("/health")
      .set("Origin", "http://localhost:5173");
    assert.equal(res1.status, 200);
    assert.equal(res1.headers["access-control-allow-origin"], "http://localhost:5173");

    const res2 = await request(app)
      .get("/health")
      .set("Origin", "http://127.0.0.1:5173");
    assert.equal(res2.status, 200);
    assert.equal(res2.headers["access-control-allow-origin"], "http://127.0.0.1:5173");
  });

  it("blocks unauthenticated access to all checkout & order endpoints with 401", async () => {
    assert.equal(
      (await request(app).post("/api/v1/workshops/payment-intents").send({})).status,
      401,
    );
    assert.equal(
      (await request(app).get("/api/v1/workshops/payment-intents/11111111-1111-4111-8111-111111111111")).status,
      401,
    );
    assert.equal(
      (await request(app).post("/api/v1/workshops/payment-intents/11111111-1111-4111-8111-111111111111/switch-qr")).status,
      401,
    );
    assert.equal(
      (await request(app).post("/api/v1/workshops/orders").send({})).status,
      401,
    );
    assert.equal(
      (await request(app).get("/api/v1/workshops/my-orders")).status,
      401,
    );
  });

  it("enforces role boundaries: users blocked from admin routes (403) and admins blocked from user checkout (403)", async () => {
    assert.equal(
      (
        await request(app)
          .get("/api/v1/admin/workshops/orders")
          .set("Authorization", `Bearer ${userToken}`)
      ).status,
      403,
    );
    assert.equal(
      (
        await request(app)
          .post("/api/v1/admin/workshops/orders/reconcile-csv")
          .set("Authorization", `Bearer ${userToken}`)
          .send({ upi_code: "1", csv_text: "utr,amount", mode: "preview" })
      ).status,
      403,
    );
    assert.equal(
      (
        await request(app)
          .delete("/api/v1/admin/workshops/upi-pool/1")
          .set("Authorization", `Bearer ${userToken}`)
      ).status,
      403,
    );
    // Non-privileged admin must also receive 403 on DELETE /upi-pool/:upiCode
    assert.equal(
      (
        await request(app)
          .delete("/api/v1/admin/workshops/upi-pool/1")
          .set("Authorization", `Bearer ${adminToken}`)
      ).status,
      403,
    );
    assert.equal(
      (
        await request(app)
          .post("/api/v1/workshops/payment-intents")
          .set("Authorization", `Bearer ${adminToken}`)
          .send({})
      ).status,
      403,
    );
  });

  it("rejects malformed UTR, UUID, rejection reasons, and unsafe QR URLs with 400", async () => {
    const badUtr = await request(app)
      .post("/api/v1/workshops/orders")
      .set("Authorization", `Bearer ${userToken}`)
      .send({
        intent_id: "11111111-1111-4111-8111-111111111111",
        idempotency_key: "22222222-2222-4222-8222-222222222222",
        buyer_name: "Arun Kumar",
        buyer_email: "arun@ceg.edu",
        buyer_phone: "9876543210",
        sender_upi_id: "arun@okaxis",
        utr_number: "12345",
      });
    assert.equal(badUtr.status, 400);

    const badReject = await request(app)
      .patch("/api/v1/admin/workshops/orders/11111111-1111-4111-8111-111111111111/status")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ status: "REJECTED", rejection_reason: "" });
    assert.equal(badReject.status, 400);

    const badQr = await request(app)
      .post("/api/v1/admin/workshops/upi-pool")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({
        upi_code: "99",
        owner_name: "Evil",
        upi_id: "evil@okaxis",
        qr_image_url: "javascript:alert(1)",
      });
    assert.equal(badQr.status, 400);

    const badIntentId = await request(app)
      .get("/api/v1/workshops/payment-intents/not-a-uuid")
      .set("Authorization", `Bearer ${userToken}`);
    assert.equal(badIntentId.status, 400);
  });

  it("enforces superadmin-only RBAC and validation on workshop CRUD routes", async () => {
    const validBody = {
      slug: "intro-ctf-reach27",
      title: "Practical CTF & Web Exploitation",
      description: "Hands-on web security lab covering OWASP vulnerabilities.",
      format: "HANDS_ON",
      difficulty: "Intermediate",
      date: "2027-02-13",
      start_time: "10:00",
      end_time: "13:00",
      venue: "DCSE Seminar Hall 1, CEG",
      fee_paise: 49900,
      capacity: 60,
      status: "OPEN",
    };

    // Unauthenticated -> 401
    assert.equal((await request(app).get("/api/v1/admin/workshops/manage")).status, 401);
    assert.equal((await request(app).post("/api/v1/admin/workshops").send(validBody)).status, 401);
    assert.equal((await request(app).patch("/api/v1/admin/workshops/1").send({ status: "CLOSED" })).status, 401);
    assert.equal((await request(app).delete("/api/v1/admin/workshops/1")).status, 401);

    // Student user -> 403
    assert.equal(
      (await request(app).get("/api/v1/admin/workshops/manage").set("Authorization", `Bearer ${userToken}`)).status,
      403,
    );
    assert.equal(
      (await request(app).post("/api/v1/admin/workshops").set("Authorization", `Bearer ${userToken}`).send(validBody)).status,
      403,
    );

    // Non-privileged admin -> 403 on all 4 management endpoints
    assert.equal(
      (await request(app).get("/api/v1/admin/workshops/manage").set("Authorization", `Bearer ${adminToken}`)).status,
      403,
    );
    assert.equal(
      (await request(app).post("/api/v1/admin/workshops").set("Authorization", `Bearer ${adminToken}`).send(validBody)).status,
      403,
    );
    assert.equal(
      (await request(app).patch("/api/v1/admin/workshops/1").set("Authorization", `Bearer ${adminToken}`).send({ status: "CLOSED" })).status,
      403,
    );
    assert.equal(
      (await request(app).delete("/api/v1/admin/workshops/1").set("Authorization", `Bearer ${adminToken}`)).status,
      403,
    );

    // Invalid IDs -> 400 (even for privileged admin)
    const superToken = signToken({ role: "admin", admin_id: 99, email: "super@ceg.edu", privileged: true });
    assert.equal(
      (await request(app).patch("/api/v1/admin/workshops/not-a-number").set("Authorization", `Bearer ${superToken}`).send({ status: "CLOSED" })).status,
      400,
    );
    assert.equal(
      (await request(app).delete("/api/v1/admin/workshops/0").set("Authorization", `Bearer ${superToken}`)).status,
      400,
    );

    // Validator unit checks
    assert.equal(createWorkshopSchema.safeParse(validBody).success, true);
    assert.equal(createWorkshopSchema.safeParse({ ...validBody, slug: "Bad Slug!" }).success, false);
    assert.equal(createWorkshopSchema.safeParse({ ...validBody, date: "2027-02-31" }).success, false);
    assert.equal(createWorkshopSchema.safeParse({ ...validBody, start_time: "14:00", end_time: "13:00" }).success, false);
    assert.equal(createWorkshopSchema.safeParse({ ...validBody, fee_paise: -1 }).success, false);
    assert.equal(createWorkshopSchema.safeParse({ ...validBody, capacity: 0 }).success, false);
    assert.equal(createWorkshopSchema.safeParse({ ...validBody, banner_url: "javascript:alert(1)" }).success, false);
    assert.equal(updateWorkshopSchema.safeParse({ start_time: "15:00", end_time: "15:00" }).success, false);
    assert.equal(isSafeExternalUrl("https://linkedin.com/in/example"), true);
    assert.equal(isSafeExternalUrl("javascript:alert(1)"), false);
  });
});
