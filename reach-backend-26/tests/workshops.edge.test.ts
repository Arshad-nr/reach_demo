import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { eq, getTableName, sql } from "drizzle-orm";
import { db } from "../src/db/index";
import { orders, upiAccounts } from "../src/db/schema";
import {
  calculatePricing,
  detectWorkshopOverlaps,
  emptyLoad,
  normalizePhone,
  parseBankCsvRows,
  parseCsvLine,
  parseRupeesToPaise,
  selectOptimalUpiAccount,
  type DiscountRuleRecord,
  type SchedulableWorkshop,
  type UpiAccountCandidate,
  type UpiLoadSnapshot,
} from "../src/services/workshops/workshop.logic";
import {
  WorkshopServiceError,
  createPaymentIntent,
  createWorkshop,
  deleteWorkshop,
  emergencyRemoveUpiAccount,
  getPaymentIntentById,
  listManagedWorkshops,
  reconcileOrdersFromCsv,
  resetSwitchQrRateLimits,
  submitWorkshopOrder,
  switchPaymentIntentQr,
  updateAdminOrderStatus,
  updateWorkshop,
} from "../src/services/workshops/workshops.service";
import {
  attendeeDraftSchema,
  createUpiAccountSchema,
  submitOrderSchema,
} from "../src/validators/workshops.validator";

function makeUpi(overrides: Partial<UpiAccountCandidate> & { upi_code: string }): UpiAccountCandidate {
  return {
    id: 1,
    owner_name: `Owner ${overrides.upi_code}`,
    owner_admin_id: 1,
    upi_id: `owner${overrides.upi_code}@okaxis`,
    qr_image_url: `/qr/${overrides.upi_code}.png`,
    channel: "ONLINE",
    daily_txn_cap: 10,
    daily_amount_cap_paise: 100000,
    status: "ACTIVE",
    ...overrides,
  };
}

function makePgError(code: string, constraint?: string): Error {
  const err = new Error(`pg error ${code}`);
  (err as { cause?: { code: string; constraint?: string } }).cause = { code, constraint };
  return err;
}

function tableNameOf(tbl: unknown): string {
  try {
    return getTableName(tbl as Parameters<typeof getTableName>[0]);
  } catch {
    return "";
  }
}

// Minimal Drizzle SQL inspect helper (extracts SQL string from Drizzle query objects or sql`` templates)
function querySqlString(query: unknown): string {
  try {
    const q = query as {
      toSQL?: () => { sql: string; params: unknown[] };
      queryChunks?: Array<{ value?: unknown }>;
    };
    if (typeof q?.toSQL === "function") return q.toSQL().sql;
    if (Array.isArray(q?.queryChunks)) {
      return q.queryChunks
        .map((chunk) => {
          if (Array.isArray(chunk?.value)) return chunk.value.join("");
          if (typeof chunk?.value === "string") return chunk.value;
          return "";
        })
        .join("");
    }
  } catch {
    // ignore
  }
  return "";
}

function makeIntentRow(overrides: Record<string, unknown> = {}) {
  const now = new Date("2027-02-10T10:00:00.000Z");
  return {
    id: "11111111-1111-4111-8111-111111111111",
    user_id: 7,
    assigned_upi_code: "1",
    excluded_upi_codes: [] as string[],
    expected_amount_paise: 50000,
    channel: "ONLINE" as const,
    state: "HOLD",
    expires_at: new Date(now.getTime() + 60_000),
    order_draft_json: {
      workshop_ids: [1],
      attendees: [
        {
          workshop_id: 1,
          attendee_name: "Arun",
          attendee_email: "a@ceg.edu",
          attendee_phone: "9876543210",
          college: "CEG",
        },
      ],
      overlap_acknowledged: false,
      applied_discount_rule_id: null,
      subtotal_paise: 50000,
      discount_paise: 0,
    },
    ...overrides,
  };
}

function makeSubmitPayload(overrides: Record<string, unknown> = {}) {
  return {
    intent_id: "11111111-1111-4111-8111-111111111111",
    idempotency_key: "22222222-2222-4222-8222-222222222222",
    buyer_name: "Arun",
    buyer_email: "a@ceg.edu",
    buyer_phone: "9876543210",
    sender_upi_id: "arun@okaxis",
    utr_number: "412345678901",
    ...overrides,
  };
}

function makeOrderRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "ord-1",
    user_id: 7,
    pass_code: "RCH27-WS-AAAAAA",
    status: "PENDING",
    amount_paise: 50000,
    utr_number: "412345678901",
    assigned_upi_code: "1",
    over_capacity_flag: false,
    overlap_acknowledged: false,
    created_at: new Date("2027-02-10T10:00:00.000Z"),
    ...overrides,
  };
}

const origTransaction = db.transaction.bind(db);
const origSelect = db.select.bind(db);
const origUpdate = db.update.bind(db);
const origExecute = db.execute.bind(db);

function restoreDb() {
  (db as unknown as Record<string, unknown>).transaction = origTransaction;
  (db as unknown as Record<string, unknown>).select = origSelect;
  (db as unknown as Record<string, unknown>).update = origUpdate;
  (db as unknown as Record<string, unknown>).execute = origExecute;
  resetSwitchQrRateLimits();
}

afterEach(() => {
  restoreDb();
});

describe("1. Rolling 24h QR rotation & cap edge cases", () => {
  it("enforces exact txn cap and exact amount cap boundaries", () => {
    const q1 = makeUpi({ upi_code: "1", daily_txn_cap: 15, daily_amount_cap_paise: 100000 });
    const loads = new Map<string, UpiLoadSnapshot>();

    // 14/15 txns and 50000 + 50000 == 100000 -> ELIGIBLE
    loads.set("1", {
      ...emptyLoad(),
      approved_24h: 10,
      pending_24h: 2,
      active_holds: 2,
      approved_amount_24h_paise: 50000,
    });
    assert.equal(selectOptimalUpiAccount([q1], loads, 50000, [], "ONLINE")?.upi_code, "1");

    // 50000 + 50001 > 100000 -> EXCLUDED
    assert.equal(selectOptimalUpiAccount([q1], loads, 50001, [], "ONLINE"), null);

    // 15/15 txns -> EXCLUDED even with ₹0 left
    loads.set("1", {
      ...emptyLoad(),
      approved_24h: 15,
      approved_amount_24h_paise: 1000,
    });
    assert.equal(selectOptimalUpiAccount([q1], loads, 0, [], "ONLINE"), null);
  });

  it("handles daily_txn_cap = 0 and negative cap safely without dividing by zero", () => {
    const zeroCap = makeUpi({ upi_code: "zero", daily_txn_cap: 0, daily_amount_cap_paise: 100000 });
    const negCap = makeUpi({ upi_code: "neg", daily_txn_cap: -5, daily_amount_cap_paise: 100000 });
    const loads = new Map<string, UpiLoadSnapshot>();

    assert.equal(selectOptimalUpiAccount([zeroCap, negCap], loads, 100, [], "ONLINE"), null);

    const parsed = createUpiAccountSchema.safeParse({
      upi_code: "10",
      owner_name: "Test",
      upi_id: "test@okaxis",
      qr_image_url: "/qr/10.png",
      daily_txn_cap: 0,
    });
    assert.equal(parsed.success, false);
  });

  it("filters all non-ACTIVE statuses, supports BOTH channel, and handles exhausted exclusions", () => {
    const statuses: UpiAccountCandidate["status"][] = [
      "PAUSED",
      "EXHAUSTED",
      "ARCHIVED",
      "EMERGENCY_DISABLED",
    ];
    const inactive = statuses.map((status, i) =>
      makeUpi({ upi_code: String(i + 1), status, channel: "BOTH" }),
    );
    assert.equal(selectOptimalUpiAccount(inactive, new Map(), 100, [], "ONLINE"), null);
    assert.equal(selectOptimalUpiAccount(inactive, new Map(), 100, [], "ONSITE"), null);

    const both = makeUpi({ upi_code: "both", channel: "BOTH" });
    const online = makeUpi({ upi_code: "on", channel: "ONLINE" });
    assert.equal(selectOptimalUpiAccount([both, online], new Map(), 100, [], "ONSITE")?.upi_code, "both");
    assert.equal(selectOptimalUpiAccount([both, online], new Map(), 100, ["both", "on"], "ONLINE"), null);
  });

  it("uses numeric sorting tie-breaker ('2' before '10', 'QR-2' before 'QR-10')", () => {
    const c1 = makeUpi({ upi_code: "10" });
    const c2 = makeUpi({ upi_code: "2" });
    const c3 = makeUpi({ upi_code: "1" });
    assert.equal(selectOptimalUpiAccount([c1, c2, c3], new Map(), 100, [], "ONLINE")?.upi_code, "1");
    assert.equal(selectOptimalUpiAccount([c1, c2], new Map(), 100, [], "ONLINE")?.upi_code, "2");

    const p1 = makeUpi({ upi_code: "QR-10" });
    const p2 = makeUpi({ upi_code: "QR-2" });
    assert.equal(selectOptimalUpiAccount([p1, p2], new Map(), 100, [], "ONLINE")?.upi_code, "QR-2");
  });

  it("selectOptimalUpiAccount rejects negative and non-finite expectedAmountPaise", () => {
    const q1 = makeUpi({ upi_code: "1", daily_amount_cap_paise: 100000 });
    const loads = new Map<string, UpiLoadSnapshot>([
      ["1", { ...emptyLoad(), approved_24h: 1, approved_amount_24h_paise: 100000 }],
    ]);
    // At exact cap: 0 paise is still within cap
    assert.equal(selectOptimalUpiAccount([q1], loads, 0, [], "ONLINE")?.upi_code, "1");
    // Over cap by 5000: negative expectedAmountPaise MUST be rejected (cannot bypass cap)
    loads.set("1", { ...emptyLoad(), approved_24h: 1, approved_amount_24h_paise: 105000 });
    assert.equal(selectOptimalUpiAccount([q1], loads, -10000, [], "ONLINE"), null);
    assert.equal(selectOptimalUpiAccount([q1], new Map(), -1, [], "ONLINE"), null);
    assert.equal(selectOptimalUpiAccount([q1], new Map(), Number.NaN, [], "ONLINE"), null);
    assert.equal(selectOptimalUpiAccount([q1], new Map(), Number.POSITIVE_INFINITY, [], "ONLINE"), null);
  });

  it("zero-fee workshop pricing returns total_paise = 0 (yet submitOrderSchema still requires 12-digit UTR)", (t) => {
    const freeWs: SchedulableWorkshop = {
      id: 99,
      title: "Free Talk",
      date: "2027-02-12",
      start_time: "10:00:00",
      end_time: "11:00:00",
      fee_paise: 0,
    };
    const pricing = calculatePricing(
      [freeWs],
      [{ workshop_id: 99, attendee_email: "a@b.edu", attendee_phone: "9876543210" }],
      [],
    );
    assert.equal(pricing.total_paise, 0);

    const noUtr = submitOrderSchema.safeParse({
      intent_id: "11111111-1111-4111-8111-111111111111",
      idempotency_key: "22222222-2222-4222-8222-222222222222",
      buyer_name: "Arun",
      buyer_email: "a@b.edu",
      buyer_phone: "9876543210",
      sender_upi_id: "",
      utr_number: "",
    });
    t.diagnostic("Free workshop (₹0) still cannot bypass UTR/VPA validation in submitOrderSchema");
    assert.equal(noUtr.success, false);
  });

  it("calculatePricing handles GROUP_SEATS discount capping at subtotal and ignores inactive & COMBO rules", () => {
    const ws: SchedulableWorkshop = {
      id: 1,
      title: "WS1",
      date: "2027-02-12",
      start_time: "09:00:00",
      end_time: "11:00:00",
      fee_paise: 30000,
    };
    const rules: DiscountRuleRecord[] = [
      {
        id: 1,
        name: "Huge inactive",
        rule_type: "GROUP_SEATS",
        min_qty: 2,
        applicable_workshop_ids: [],
        discount_paise: 999999,
        fixed_bundle_price_paise: null,
        is_active: false,
      },
      {
        id: 2,
        name: "Over-discount active group",
        rule_type: "GROUP_SEATS",
        min_qty: 2,
        applicable_workshop_ids: [],
        discount_paise: 999999,
        fixed_bundle_price_paise: null,
        is_active: true,
      },
      {
        id: 3,
        name: "Active legacy combo",
        rule_type: "COMBO_WORKSHOPS",
        min_qty: 2,
        applicable_workshop_ids: [],
        discount_paise: 5000,
        fixed_bundle_price_paise: null,
        is_active: true,
      },
    ];
    const res = calculatePricing(
      [ws],
      [
        { workshop_id: 1, attendee_email: "a@ceg.edu", attendee_phone: "9876543210" },
        { workshop_id: 1, attendee_email: "b@ceg.edu", attendee_phone: "+91 9876543211" },
      ],
      rules,
    );
    assert.equal(res.subtotal_paise, 60000);
    assert.equal(res.discount_paise, 60000);
    assert.equal(res.total_paise, 0);
    assert.equal(res.applied_rule?.id, 2);
  });
});

describe("2. Drizzle SQL FOR UPDATE OF & transaction lock-order / SAVEPOINT guarantees", () => {
  it("updateAdminOrderStatus locks ONLY orders using FOR UPDATE OF \"orders\" (not upi_accounts)", async () => {
    const scopedSql = db
      .select({ order: orders, owner_admin_id: upiAccounts.owner_admin_id })
      .from(orders)
      .innerJoin(upiAccounts, eq(orders.assigned_upi_code, upiAccounts.upi_code))
      .where(eq(orders.id, "11111111-1111-4111-8111-111111111111"))
      .for("update", { of: orders })
      .toSQL().sql;
    assert.match(scopedSql, /for update of "orders"$/i);

    let capturedForArgs: unknown[] | null = null;
    const now = new Date("2027-02-10T10:00:00.000Z");
    const fakeTx = {
      execute: async () => ({ rows: [{ now }] }),
      select: () => {
        const chain: Record<string, unknown> = {
          from: () => chain,
          innerJoin: () => chain,
          where: () => chain,
          for: (...args: unknown[]) => {
            capturedForArgs = args;
            return Promise.resolve([{ order: makeOrderRow(), owner_admin_id: 9 }]);
          },
        };
        return chain;
      },
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [makeOrderRow({ status: "APPROVED" })],
          }),
        }),
      }),
    };
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(fakeTx);

    const updated = await updateAdminOrderStatus(9, false, "11111111-1111-4111-8111-111111111111", {
      status: "APPROVED",
    });
    assert.equal(updated.status, "APPROVED");
    assert.ok(capturedForArgs, "expected .for() to be called");
    assert.equal(capturedForArgs[0], "update");
    assert.deepEqual(capturedForArgs[1], { of: orders });
  });

  it("createPaymentIntent, submitWorkshopOrder, and switchPaymentIntentQr all lock users FIRST (no AB-BA deadlock)", async () => {
    const now = new Date("2027-02-10T10:00:00.000Z");

    const recordOps = (mode: "create" | "submit" | "switch") => {
      const ops: string[] = [];
      let currentTable = "";

      const makeTx = () => ({
        execute: async () => ({ rows: [{ now }] }),
        transaction: async (fn: (sp: unknown) => unknown) => fn(makeTx()),
        select: () => {
          const chain: Record<string, unknown> = {
            from: (tbl: unknown) => {
              currentTable = tableNameOf(tbl);
              return chain;
            },
            innerJoin: () => chain,
            where: () => chain,
            groupBy: () => Promise.resolve([]),
            orderBy: () => chain,
            limit: () => Promise.resolve([]),
            for: () => {
              const tbl = currentTable;
              ops.push(`LOCK:${tbl}`);
              if (tbl === "users") {
                return Promise.resolve([{ user_id: 7, email: "a@ceg.edu", phone: "9876543210" }]);
              }
              if (tbl === "workshops") {
                return Promise.resolve([
                  {
                    id: 1,
                    title: "WS1",
                    date: "2027-02-12",
                    start_time: "09:00:00",
                    end_time: "12:00:00",
                    fee_paise: 50000,
                    capacity: 50,
                    status: "OPEN",
                  },
                ]);
              }
              if (tbl === "payment_intents") {
                return Promise.resolve([makeIntentRow({ expires_at: new Date(now.getTime() + 60_000) })]);
              }
              if (tbl === "upi_accounts") {
                return Promise.resolve([makeUpi({ upi_code: mode === "switch" ? "2" : "1" })]);
              }
              return Promise.resolve([]);
            },
            then: (resolve: (v: unknown) => void) => resolve([]),
          };
          return chain;
        },
        update: (tbl: unknown) => {
          const tblName = tableNameOf(tbl);
          const chain: Record<string, unknown> = {
            set: (vals: Record<string, unknown>) => {
              ops.push(`UPDATE:${tblName}(${String(vals.state || "")})`);
              return chain;
            },
            where: () => Promise.resolve([]),
          };
          return chain;
        },
        insert: () => ({
          values: () => ({
            returning: async () => [makeOrderRow({ id: "ord-1", created_at: now })],
            then: (resolve: (v: unknown) => void) => resolve([]),
          }),
        }),
        delete: () => ({ where: () => Promise.resolve([]) }),
      });

      return { ops, makeTx };
    };

    const createProbe = recordOps("create");
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(createProbe.makeTx());
    await createPaymentIntent(7, {
      workshop_ids: [1],
      attendees: [
        {
          workshop_id: 1,
          attendee_name: "Arun",
          attendee_email: "a@ceg.edu",
          attendee_phone: "9876543210",
          college: "CEG",
        },
      ],
      overlap_acknowledged: false,
      channel: "ONLINE",
    });

    const submitProbe = recordOps("submit");
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(submitProbe.makeTx());
    await submitWorkshopOrder(7, makeSubmitPayload());

    const switchProbe = recordOps("switch");
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(switchProbe.makeTx());
    await switchPaymentIntentQr(7, "11111111-1111-4111-8111-111111111111");

    // All three serialize per-user operations on LOCK:users FIRST
    assert.equal(createProbe.ops[0], "LOCK:users");
    assert.equal(submitProbe.ops[0], "LOCK:users");
    assert.equal(switchProbe.ops[0], "LOCK:users");

    assert.ok(createProbe.ops.indexOf("LOCK:users") < createProbe.ops.indexOf("LOCK:workshops"));
    assert.ok(submitProbe.ops.indexOf("LOCK:users") < submitProbe.ops.indexOf("LOCK:payment_intents"));
    assert.ok(submitProbe.ops.indexOf("LOCK:payment_intents") < submitProbe.ops.indexOf("LOCK:workshops"));
    assert.ok(switchProbe.ops.indexOf("LOCK:users") < switchProbe.ops.indexOf("LOCK:payment_intents"));
  });

  it("submitWorkshopOrder wraps pass_code 23505 retry in SAVEPOINT (no 25P02) and succeeds on retry", async () => {
    const now = new Date("2027-02-10T10:00:00.000Z");
    let txAborted = false;
    let savepointCalls = 0;
    let insertCalls = 0;

    const makeExec = (): Record<string, unknown> => ({
      execute: async () => ({ rows: [{ now }] }),
      transaction: async (fn: (sp: unknown) => unknown) => {
        savepointCalls += 1;
        const prevAborted = txAborted;
        try {
          return await fn(makeExec());
        } catch (err) {
          txAborted = prevAborted; // SAVEPOINT rollback restores outer tx state
          throw err;
        }
      },
      select: () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          innerJoin: () => chain,
          where: () => chain,
          groupBy: () => Promise.resolve([]),
          orderBy: () => chain,
          limit: () => {
            if (txAborted) throw makePgError("25P02");
            return Promise.resolve([]);
          },
          for: () => {
            if (txAborted) throw makePgError("25P02");
            if (tbl === "users") return Promise.resolve([{ user_id: 7 }]);
            if (tbl === "payment_intents") {
              return Promise.resolve([makeIntentRow({ expires_at: new Date(now.getTime() + 60_000) })]);
            }
            if (tbl === "workshops") {
              return Promise.resolve([{ id: 1, title: "WS1", capacity: 50 }]);
            }
            return Promise.resolve([]);
          },
          then: (resolve: (v: unknown) => void) => resolve([]),
        };
        return chain;
      },
      update: () => ({
        set: () => ({
          where: async () => {
            if (txAborted) throw makePgError("25P02");
            return [];
          },
        }),
      }),
      insert: () => ({
        values: () => ({
          returning: async () => {
            insertCalls += 1;
            if (txAborted) throw makePgError("25P02");
            if (insertCalls === 1) {
              txAborted = true; // PG aborts current (sub)transaction on 23505
              throw makePgError("23505", "orders_pass_code_key");
            }
            return [makeOrderRow({ id: "ord-retry", pass_code: "RCH27-WS-RETRY1", created_at: now })];
          },
          then: (resolve: (v: unknown) => void) => {
            if (txAborted) throw makePgError("25P02");
            resolve([]);
          },
        }),
      }),
    });

    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeExec());

    const res = await submitWorkshopOrder(7, makeSubmitPayload());
    assert.equal(res.replayed, false);
    assert.equal(res.order.pass_code, "RCH27-WS-RETRY1");
    assert.equal(insertCalls, 2);
    assert.equal(savepointCalls, 2);
    assert.equal(txAborted, false);
  });

  it("submitWorkshopOrder handles idempotency_key 23505 inside SAVEPOINT by replaying own order and rejecting other user", async () => {
    const now = new Date("2027-02-10T10:00:00.000Z");

    const runWithOwner = async (ownerUserId: number) => {
      let txAborted = false;
      let orderSelectCount = 0;

      const makeExec = (): Record<string, unknown> => ({
        execute: async () => ({ rows: [{ now }] }),
        transaction: async (fn: (sp: unknown) => unknown) => {
          const prevAborted = txAborted;
          try {
            return await fn(makeExec());
          } catch (err) {
            txAborted = prevAborted;
            throw err;
          }
        },
        select: () => {
          let tbl = "";
          const chain: Record<string, unknown> = {
            from: (t: unknown) => {
              tbl = tableNameOf(t);
              return chain;
            },
            innerJoin: () => chain,
            where: () => chain,
            groupBy: () => Promise.resolve([]),
            orderBy: () => chain,
            limit: async () => {
              if (txAborted) throw makePgError("25P02");
              if (tbl === "orders") {
                orderSelectCount += 1;
                // 1: initial existingByKey -> miss; 2: existingByIntent -> miss; 3: post-23505 replay lookup -> hit!
                if (orderSelectCount === 3) {
                  return [makeOrderRow({ id: "ord-race", user_id: ownerUserId, pass_code: "RCH27-WS-RACE01", created_at: now })];
                }
              }
              return [];
            },
            for: () => {
              if (txAborted) throw makePgError("25P02");
              if (tbl === "users") return Promise.resolve([{ user_id: 7 }]);
              if (tbl === "payment_intents") {
                return Promise.resolve([makeIntentRow({ expires_at: new Date(now.getTime() + 60_000) })]);
              }
              if (tbl === "workshops") {
                return Promise.resolve([{ id: 1, title: "WS1", capacity: 50 }]);
              }
              return Promise.resolve([]);
            },
            then: (resolve: (v: unknown) => void) => resolve([]),
          };
          return chain;
        },
        insert: () => ({
          values: () => ({
            returning: async () => {
              txAborted = true;
              throw makePgError("23505", "orders_idempotency_key_key");
            },
          }),
        }),
      });

      (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
        fn(makeExec());
      return submitWorkshopOrder(7, makeSubmitPayload());
    };

    const replayed = await runWithOwner(7);
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.order.pass_code, "RCH27-WS-RACE01");

    await assert.rejects(
      () => runWithOwner(99),
      (err: unknown) => err instanceof WorkshopServiceError && err.statusCode === 403 && err.code === "FORBIDDEN",
    );
  });

  it("emergencyRemoveUpiAccount wraps sp.delete in SAVEPOINT (handles 23503 without 25P02) and reports real affected_active_holds on DELETE", async () => {
    const now = new Date("2027-02-10T10:00:00.000Z");

    // Case A: concurrent 23503 on delete rolls back savepoint cleanly and falls back to EMERGENCY_DISABLED
    let txAborted = false;
    let savepointCalls = 0;
    const makeFallbackExec = (): Record<string, unknown> => ({
      execute: async () => ({ rows: [{ now }] }),
      transaction: async (fn: (sp: unknown) => unknown) => {
        savepointCalls += 1;
        const prevAborted = txAborted;
        try {
          return await fn(makeFallbackExec());
        } catch (err) {
          txAborted = prevAborted;
          throw err;
        }
      },
      select: () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          where: () => chain,
          for: () => {
            if (txAborted) throw makePgError("25P02");
            return Promise.resolve([makeUpi({ upi_code: "1", owner_admin_id: 9 })]);
          },
          then: (resolve: (v: unknown) => void) => {
            if (txAborted) throw makePgError("25P02");
            if (tbl === "orders") return resolve([{ total: 0 }]);
            if (tbl === "payment_intents") return resolve([{ id: "hold-1" }, { id: "hold-2" }]);
            return resolve([]);
          },
        };
        return chain;
      },
      delete: () => ({
        where: async () => {
          txAborted = true;
          throw makePgError("23503", "orders_assigned_upi_code_fkey");
        },
      }),
      update: () => ({
        set: () => ({
          where: async () => {
            if (txAborted) throw makePgError("25P02");
            return [];
          },
        }),
      }),
    });

    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeFallbackExec());

    const fallbackRes = await emergencyRemoveUpiAccount(9, true, "1");
    assert.equal(fallbackRes.action, "EMERGENCY_DISABLED");
    assert.equal(fallbackRes.linked_orders, 1);
    assert.equal(fallbackRes.affected_active_holds, 2);
    assert.equal(savepointCalls, 1);
    assert.equal(txAborted, false);

    // Case B: clean delete with 3 active holds reports affected_active_holds = 3
    let deleted = false;
    const makeDeleteExec = (): Record<string, unknown> => ({
      execute: async () => ({ rows: [{ now }] }),
      transaction: async (fn: (sp: unknown) => unknown) => fn(makeDeleteExec()),
      select: () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          where: () => chain,
          for: () => Promise.resolve([makeUpi({ upi_code: "1", owner_admin_id: 9 })]),
          then: (resolve: (v: unknown) => void) => {
            if (tbl === "orders") return resolve([{ total: 0 }]);
            if (tbl === "payment_intents") return resolve([{ id: "h1" }, { id: "h2" }, { id: "h3" }]);
            return resolve([]);
          },
        };
        return chain;
      },
      delete: () => ({
        where: async () => {
          deleted = true;
          return [];
        },
      }),
    });
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeDeleteExec());

    const delRes = await emergencyRemoveUpiAccount(9, true, "1");
    assert.equal(deleted, true);
    assert.equal(delRes.action, "DELETED");
    assert.equal(delRes.linked_orders, 0);
    assert.equal(delRes.affected_active_holds, 3);
  });
});

describe("3. Grace window, expired-intent switch-QR, & exact expiry", () => {
  it("submitWorkshopOrder enforces 24h GRACE_WINDOW_EXPIRED for stale HOLD as well as EXPIRED", async () => {
    const now = new Date("2027-02-12T10:00:00.000Z");
    const expired30hAgo = new Date(now.getTime() - 30 * 60 * 60 * 1000);
    const expired23hAgo = new Date(now.getTime() - 23 * 60 * 60 * 1000);

    const setupSubmit = (state: string, expiresAt: Date) => {
      const makeExec = (): Record<string, unknown> => ({
        execute: async () => ({ rows: [{ now }] }),
        transaction: async (fn: (sp: unknown) => unknown) => fn(makeExec()),
        select: () => {
          let tbl = "";
          const chain: Record<string, unknown> = {
            from: (t: unknown) => {
              tbl = tableNameOf(t);
              return chain;
            },
            innerJoin: () => chain,
            where: () => chain,
            groupBy: () => Promise.resolve([]),
            orderBy: () => chain,
            limit: () => Promise.resolve([]),
            for: () => {
              if (tbl === "users") return Promise.resolve([{ user_id: 7 }]);
              if (tbl === "payment_intents") return Promise.resolve([makeIntentRow({ state, expires_at: expiresAt })]);
              if (tbl === "workshops") return Promise.resolve([{ id: 1, title: "WS1", capacity: 1 }]);
              return Promise.resolve([]);
            },
            then: (resolve: (v: unknown) => void) => resolve([]),
          };
          return chain;
        },
        insert: () => ({
          values: () => ({
            returning: async () => [makeOrderRow({ id: "ord-grace", pass_code: "RCH27-WS-GRACE1", created_at: now })],
            then: (resolve: (v: unknown) => void) => resolve([]),
          }),
        }),
        update: () => ({ set: () => ({ where: () => Promise.resolve([]) }) }),
      });
      (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) => fn(makeExec());
    };

    // Stale HOLD past 24h -> rejected
    setupSubmit("HOLD", expired30hAgo);
    await assert.rejects(
      () => submitWorkshopOrder(7, makeSubmitPayload()),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "GRACE_WINDOW_EXPIRED",
    );

    // Stale HOLD within 24h grace window -> accepted
    setupSubmit("HOLD", expired23hAgo);
    const accepted = await submitWorkshopOrder(7, makeSubmitPayload());
    assert.equal(accepted.replayed, false);
    assert.equal(accepted.order.pass_code, "RCH27-WS-GRACE1");
  });

  it("submitWorkshopOrder rejects EXPIRED intent after 24h with GRACE_WINDOW_EXPIRED", async () => {
    const now = new Date("2027-02-12T10:00:00.000Z");
    const expired25hAgo = new Date(now.getTime() - 25 * 60 * 60 * 1000);
    const fakeTx = {
      execute: async () => ({ rows: [{ now }] }),
      select: () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          where: () => chain,
          limit: () => Promise.resolve([]),
          for: () => {
            if (tbl === "users") return Promise.resolve([{ user_id: 7 }]);
            if (tbl === "payment_intents") {
              return Promise.resolve([makeIntentRow({ state: "EXPIRED", expires_at: expired25hAgo })]);
            }
            return Promise.resolve([]);
          },
        };
        return chain;
      },
    };
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) => fn(fakeTx);

    await assert.rejects(
      () => submitWorkshopOrder(7, makeSubmitPayload()),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "GRACE_WINDOW_EXPIRED",
    );
  });

  it("switchPaymentIntentQr rejects EXPIRED intents and stale unswept HOLDs with INTENT_EXPIRED", async () => {
    const now = new Date("2027-02-12T10:00:00.000Z");

    const setupSwitch = (state: string, expiresAt: Date) => {
      const fakeTx = {
        execute: async () => ({ rows: [{ now }] }),
        select: () => {
          let tbl = "";
          const chain: Record<string, unknown> = {
            from: (t: unknown) => {
              tbl = tableNameOf(t);
              return chain;
            },
            where: () => chain,
            groupBy: () => Promise.resolve([]),
            orderBy: () => chain,
            for: () => {
              if (tbl === "users") return Promise.resolve([{ user_id: 7 }]);
              if (tbl === "payment_intents") {
                return Promise.resolve([makeIntentRow({ state, expires_at: expiresAt })]);
              }
              if (tbl === "upi_accounts") return Promise.resolve([makeUpi({ upi_code: "2" })]);
              return Promise.resolve([]);
            },
            then: (resolve: (v: unknown) => void) => resolve([]),
          };
          return chain;
        },
        update: () => ({ set: () => ({ where: () => Promise.resolve([]) }) }),
        insert: () => ({ values: () => ({ returning: async () => [{ id: "new-intent", expected_amount_paise: 50000 }] }) }),
      };
      (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) => fn(fakeTx);
    };

    setupSwitch("EXPIRED", new Date(now.getTime() - 48 * 60 * 60 * 1000));
    await assert.rejects(
      () => switchPaymentIntentQr(7, "11111111-1111-4111-8111-111111111111"),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "INTENT_EXPIRED",
    );

    setupSwitch("HOLD", now); // exact boundary expires_at <= now
    await assert.rejects(
      () => switchPaymentIntentQr(7, "11111111-1111-4111-8111-111111111111"),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "INTENT_EXPIRED",
    );
  });

  it("getPaymentIntentById uses expires_at <= now (keeps +500ms HOLD active, expires at 0ms)", async () => {
    const now = new Date("2027-02-12T10:00:00.000Z");

    const runWithExpiresAt = async (expiresAt: Date) => {
      let updatedToExpired = false;
      (db as unknown as Record<string, unknown>).execute = async () => ({ rows: [{ now }] });
      (db as unknown as Record<string, unknown>).select = () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          where: () => chain,
          limit: () =>
            tbl === "payment_intents"
              ? Promise.resolve([makeIntentRow({ expires_at: expiresAt })])
              : Promise.resolve([
                  { upi_code: "1", upi_id: "a@okaxis", qr_image_url: "/qr/1.png", owner_name: "A", status: "ACTIVE" },
                ]),
        };
        return chain;
      };
      (db as unknown as Record<string, unknown>).update = () => ({
        set: (vals: Record<string, unknown>) => ({
          where: async () => {
            if (vals.state === "EXPIRED") updatedToExpired = true;
            return [];
          },
        }),
      });
      const res = await getPaymentIntentById(7, "11111111-1111-4111-8111-111111111111");
      return { res, updatedToExpired };
    };

    const stillLive = await runWithExpiresAt(new Date(now.getTime() + 500));
    assert.equal(stillLive.res.state, "HOLD");
    assert.equal(stillLive.res.remaining_seconds, 1);
    assert.equal(stillLive.updatedToExpired, false);

    const exactExpiry = await runWithExpiresAt(now);
    assert.equal(exactExpiry.res.state, "EXPIRED");
    assert.equal(exactExpiry.res.remaining_seconds, 0);
    assert.equal(exactExpiry.updatedToExpired, true);
  });

  it("getPaymentIntentById returns QR_DISABLED for both hard-deleted (NULL) and EMERGENCY_DISABLED QRs", async () => {
    const now = new Date("2027-02-12T10:00:00.000Z");
    (db as unknown as Record<string, unknown>).execute = async () => ({ rows: [{ now }] });

    // Case 1: hard-deleted -> assigned_upi_code = null
    (db as unknown as Record<string, unknown>).select = () => {
      const chain: Record<string, unknown> = {
        from: () => chain,
        where: () => chain,
        limit: () =>
          Promise.resolve([
            makeIntentRow({ assigned_upi_code: null, expires_at: new Date(now.getTime() + 60_000) }),
          ]),
      };
      return chain;
    };
    const deletedRes = await getPaymentIntentById(7, "11111111-1111-4111-8111-111111111111");
    assert.equal(deletedRes.state, "QR_DISABLED");
    assert.equal(deletedRes.qr_disabled, true);
    assert.equal(deletedRes.qr_image_url, null);
    assert.equal(deletedRes.upi_id, null);

    // Case 2: EMERGENCY_DISABLED
    (db as unknown as Record<string, unknown>).select = () => {
      let tbl = "";
      const chain: Record<string, unknown> = {
        from: (t: unknown) => {
          tbl = tableNameOf(t);
          return chain;
        },
        where: () => chain,
        limit: () =>
          tbl === "payment_intents"
            ? Promise.resolve([
                makeIntentRow({ assigned_upi_code: "1", expires_at: new Date(now.getTime() + 60_000) }),
              ])
            : Promise.resolve([
                { upi_code: "1", upi_id: "old@okaxis", qr_image_url: "/qr/1.png", owner_name: "Old", status: "EMERGENCY_DISABLED" },
              ]),
      };
      return chain;
    };
    const disabledRes = await getPaymentIntentById(7, "11111111-1111-4111-8111-111111111111");
    assert.equal(disabledRes.state, "QR_DISABLED");
    assert.equal(disabledRes.qr_disabled, true);
    assert.equal(disabledRes.qr_image_url, null);
    assert.equal(disabledRes.upi_code, "1");
  });
});

describe("4. Idempotency replay, DUPLICATE_UTR & PG 23505 constraint mapping", () => {
  it("replays order on duplicate idempotency_key (replayed: true) and rejects cross-user reuse (403)", async () => {
    const fakeOrder = makeOrderRow();
    const fakeTx = {
      execute: async () => ({ rows: [{ now: new Date() }] }),
      select: () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          where: () => chain,
          for: () => Promise.resolve([{ user_id: 7 }]),
          limit: () => Promise.resolve(tbl === "orders" ? [fakeOrder] : []),
        };
        return chain;
      },
    };
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) => fn(fakeTx);

    const replay = await submitWorkshopOrder(7, makeSubmitPayload());
    assert.equal(replay.replayed, true);
    assert.equal(replay.order.pass_code, "RCH27-WS-AAAAAA");

    await assert.rejects(
      () =>
        submitWorkshopOrder(
          8,
          makeSubmitPayload({
            buyer_name: "Other",
            buyer_email: "o@ceg.edu",
            buyer_phone: "9876543211",
            sender_upi_id: "other@okaxis",
          }),
        ),
      (err: unknown) => err instanceof WorkshopServiceError && err.statusCode === 403,
    );
  });

  it("maps PG 23505 idx_orders_active_utr -> DUPLICATE_UTR and idx_orders_intent_id -> INTENT_ALREADY_SUBMITTED", async () => {
    const runWithConstraint = async (constraint: string) => {
      const now = new Date();
      const fakeTx: Record<string, unknown> = {
        execute: async () => ({ rows: [{ now }] }),
        transaction: async (fn: (sp: unknown) => unknown) => fn(fakeTx),
        select: () => {
          let tbl = "";
          const chain: Record<string, unknown> = {
            from: (t: unknown) => {
              tbl = tableNameOf(t);
              return chain;
            },
            innerJoin: () => chain,
            where: () => chain,
            groupBy: () => Promise.resolve([]),
            orderBy: () => chain,
            limit: () => Promise.resolve([]),
            for: () => {
              if (tbl === "users") return Promise.resolve([{ user_id: 7 }]);
              if (tbl === "payment_intents") {
                return Promise.resolve([makeIntentRow({ expires_at: new Date(now.getTime() + 60_000) })]);
              }
              return Promise.resolve([{ id: 1, title: "WS1", capacity: 50 }]);
            },
            then: (resolve: (v: unknown) => void) => resolve([]),
          };
          return chain;
        },
        insert: () => ({
          values: () => ({
            returning: async () => {
              throw makePgError("23505", constraint);
            },
          }),
        }),
      };
      (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) => fn(fakeTx);
      return submitWorkshopOrder(7, makeSubmitPayload());
    };

    await assert.rejects(
      () => runWithConstraint("idx_orders_active_utr"),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "DUPLICATE_UTR",
    );
    await assert.rejects(
      () => runWithConstraint("idx_orders_intent_id"),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "INTENT_ALREADY_SUBMITTED",
    );
  });

  it("serialized double-submit with same idempotency_key replays after user lock is released", async () => {
    const committedOrder = makeOrderRow({ id: "ord-first", pass_code: "RCH27-WS-FIRST1" });
    let lockChain = Promise.resolve();
    const ordersByKey = new Map<string, typeof committedOrder>();

    const runSerialized = (userId: number) =>
      submitWorkshopOrder(userId, makeSubmitPayload());

    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) => {
      let release!: () => void;
      const myTurn = lockChain;
      lockChain = new Promise<void>((res) => {
        release = res;
      });
      await myTurn;
      const fakeTx: Record<string, unknown> = {
        execute: async () => ({ rows: [{ now: new Date("2027-02-10T10:00:00.000Z") }] }),
        transaction: async (spFn: (sp: unknown) => unknown) => spFn(fakeTx),
        select: () => {
          let tbl = "";
          const chain: Record<string, unknown> = {
            from: (t: unknown) => {
              tbl = tableNameOf(t);
              return chain;
            },
            innerJoin: () => chain,
            where: () => chain,
            groupBy: () => Promise.resolve([]),
            orderBy: () => chain,
            limit: () => {
              if (tbl === "orders") {
                const hit = ordersByKey.get("22222222-2222-4222-8222-222222222222");
                return Promise.resolve(hit ? [hit] : []);
              }
              return Promise.resolve([]);
            },
            for: () => {
              if (tbl === "users") return Promise.resolve([{ user_id: 7 }]);
              if (tbl === "payment_intents") {
                return Promise.resolve([
                  makeIntentRow({
                    state: ordersByKey.size > 0 ? "SUBMITTED" : "HOLD",
                    expires_at: new Date("2027-02-10T10:01:00.000Z"),
                  }),
                ]);
              }
              return Promise.resolve([{ id: 1, title: "WS1", capacity: 50 }]);
            },
            then: (resolve: (v: unknown) => void) => resolve([]),
          };
          return chain;
        },
        insert: (tbl: unknown) => ({
          values: () => ({
            returning: async () => {
              if (tableNameOf(tbl) === "orders") {
                ordersByKey.set("22222222-2222-4222-8222-222222222222", committedOrder);
              }
              return [committedOrder];
            },
            then: (resolve: (v: unknown) => void) => resolve([]),
          }),
        }),
        update: () => ({ set: () => ({ where: () => Promise.resolve([]) }) }),
      };
      try {
        return await fn(fakeTx);
      } finally {
        release();
      }
    };

    const [first, second] = await Promise.all([runSerialized(7), runSerialized(7)]);
    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    assert.equal(second.order.pass_code, first.order.pass_code);
  });
});

describe("5. Duplicate self-registration, overlap, & phone validator edge cases", () => {
  it("normalizes +91 and formatting variations in phone numbers", () => {
    assert.equal(normalizePhone("+91 98765-43210"), "9876543210");
    assert.equal(normalizePhone("09876543210"), "9876543210");
    assert.equal(normalizePhone("9876543210"), "9876543210");
    assert.equal(normalizePhone(""), "");
  });

  it("attendeeDraftSchema rejects '--------' (0 digits) and fewer than 8 digits", () => {
    const hyphens = attendeeDraftSchema.safeParse({
      workshop_id: 1,
      attendee_name: "Test User",
      attendee_email: "t@ceg.edu",
      attendee_phone: "--------",
      college: "CEG",
    });
    assert.equal(hyphens.success, false);

    const tooFew = attendeeDraftSchema.safeParse({
      workshop_id: 1,
      attendee_name: "Test User",
      attendee_email: "t@ceg.edu",
      attendee_phone: "1234-567",
      college: "CEG",
    });
    assert.equal(tooFew.success, false);

    const valid = attendeeDraftSchema.safeParse({
      workshop_id: 1,
      attendee_name: "Test User",
      attendee_email: "t@ceg.edu",
      attendee_phone: "+91 98765-43210",
      college: "CEG",
    });
    assert.equal(valid.success, true);
  });

  it("allows 2 different attendees in overlapping workshops, blocks 1 attendee without overlap_acknowledged, and blocks friend row with user's phone/email", async () => {
    const now = new Date("2027-02-10T10:00:00.000Z");
    const ws1 = { id: 1, title: "WS1", date: "2027-02-12", start_time: "09:30:00", end_time: "12:30:00", fee_paise: 50000, capacity: 50, status: "OPEN" };
    const ws2 = { id: 2, title: "WS2", date: "2027-02-12", start_time: "11:00:00", end_time: "14:00:00", fee_paise: 50000, capacity: 50, status: "OPEN" };

    const setupCreateMock = (
      existingSeats: unknown[],
      userPhone = "+91 9876543210",
      returnedWorkshops: unknown[] = [ws1, ws2],
      otherSelfWorkshops: unknown[] = [],
    ) => {
      const fakeTx = {
        execute: async () => ({ rows: [{ now }] }),
        select: () => {
          let tbl = "";
          const chain: Record<string, unknown> = {
            from: (t: unknown) => {
              tbl = tableNameOf(t);
              return chain;
            },
            innerJoin: () => chain,
            where: () => chain,
            groupBy: () => Promise.resolve([]),
            orderBy: () => chain,
            limit: () => Promise.resolve([]),
            for: () => {
              if (tbl === "users") return Promise.resolve([{ email: "arun@ceg.edu", phone: userPhone }]);
              if (tbl === "workshops") return Promise.resolve(returnedWorkshops);
              if (tbl === "upi_accounts") return Promise.resolve([makeUpi({ upi_code: "1" })]);
              return Promise.resolve([]);
            },
            then: (resolve: (v: unknown) => void) =>
              resolve(
                tbl === "order_attendees"
                  ? existingSeats
                  : tbl === "workshops"
                    ? otherSelfWorkshops
                    : [],
              ),
          };
          return chain;
        },
        update: () => ({ set: () => ({ where: () => Promise.resolve([]) }) }),
        insert: () => ({ values: () => ({ returning: async () => [{ id: "int-1" }] }) }),
      };
      (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) => fn(fakeTx);
    };

    // Multi-workshop order is blocked with SINGLE_WORKSHOP_ONLY
    setupCreateMock([]);
    await assert.rejects(
      () =>
        createPaymentIntent(7, {
          workshop_ids: [1, 2],
          attendees: [
            { workshop_id: 1, attendee_name: "Alice", attendee_email: "alice@ceg.edu", attendee_phone: "9111111111", college: "CEG" },
            { workshop_id: 2, attendee_name: "Bob", attendee_email: "bob@ceg.edu", attendee_phone: "9222222222", college: "CEG" },
          ],
          overlap_acknowledged: false,
          channel: "ONLINE",
        }),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "SINGLE_WORKSHOP_ONLY",
    );

    // Guest-only booking for a workshop overlapping user's prior registration -> NO overlap warning
    const priorOtherReg = [
      { workshop_id: 2, attendee_email: "arun@ceg.edu", attendee_phone: "9876543210", pass_code: "RCH27-WS-OTHER1", status: "APPROVED" },
    ];
    setupCreateMock(priorOtherReg, "+91 9876543210", [ws1]);
    const guestOverlapOk = await createPaymentIntent(7, {
      workshop_ids: [1],
      attendees: [
        { workshop_id: 1, attendee_name: "Friend", attendee_email: "friend@ceg.edu", attendee_phone: "9111111111", college: "CEG" },
      ],
      overlap_acknowledged: false,
      channel: "ONLINE",
    });
    assert.equal(guestOverlapOk.overlap_acknowledged, false);

    // Self booking overlapping user's previously registered separate workshop without ack -> 409 TIME_OVERLAP_CONFIRM_REQUIRED
    setupCreateMock(priorOtherReg, "+91 9876543210", [ws1], [ws2]);
    await assert.rejects(
      () =>
        createPaymentIntent(7, {
          workshop_ids: [1],
          attendees: [
            { workshop_id: 1, attendee_name: "Arun", attendee_email: "arun@ceg.edu", attendee_phone: "9876543210", college: "CEG", is_self: true },
          ],
          overlap_acknowledged: false,
          channel: "ONLINE",
        }),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "TIME_OVERLAP_CONFIRM_REQUIRED",
    );

    // Same with overlap_acknowledged: true -> ALLOWED
    const acked = await createPaymentIntent(7, {
      workshop_ids: [1],
      attendees: [
        { workshop_id: 1, attendee_name: "Arun", attendee_email: "arun@ceg.edu", attendee_phone: "9876543210", college: "CEG", is_self: true },
      ],
      overlap_acknowledged: true,
      channel: "ONLINE",
    });
    assert.equal(acked.overlap_acknowledged, true);

    // Different attendee name using user's phone (with vs without +91) -> BLOCKED
    setupCreateMock(
      [
        { workshop_id: 1, attendee_email: "arun@ceg.edu", attendee_phone: "9876543210", pass_code: "RCH27-WS-DUP001", status: "PENDING" },
      ],
      "+91 9876543210",
      [ws1],
    );
    await assert.rejects(
      () =>
        createPaymentIntent(7, {
          workshop_ids: [1],
          attendees: [
            { workshop_id: 1, attendee_name: "Alias", attendee_email: "other@ceg.edu", attendee_phone: "9876543210", college: "CEG" },
          ],
          overlap_acknowledged: false,
          channel: "ONLINE",
        }),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "DUPLICATE_SELF_REGISTRATION",
    );

    // User with blank phone in DB still blocks by email and does NOT falsely match unrelated guest
    setupCreateMock(
      [{ workshop_id: 1, attendee_email: "arun@ceg.edu", attendee_phone: "", pass_code: "RCH27-WS-DUP002", status: "APPROVED" }],
      "",
      [ws1],
    );
    const friendAllowed = await createPaymentIntent(7, {
      workshop_ids: [1],
      attendees: [
        { workshop_id: 1, attendee_name: "Friend", attendee_email: "friend@ceg.edu", attendee_phone: "9333333333", college: "CEG" },
      ],
      overlap_acknowledged: false,
      channel: "ONLINE",
    });
    assert.equal(friendAllowed.upi_code, "1");

    // Stale is_self: true still blocks if user already registered
    setupCreateMock(
      [
        { workshop_id: 1, attendee_email: "arun@ceg.edu", attendee_phone: "9876543210", pass_code: "RCH27-WS-DUP003", status: "APPROVED" },
      ],
      "+91 9876543210",
      [ws1],
    );
    await assert.rejects(
      () =>
        createPaymentIntent(7, {
          workshop_ids: [1],
          attendees: [
            { workshop_id: 1, attendee_name: "Friend", attendee_email: "friend@ceg.edu", attendee_phone: "9333333333", college: "CEG", is_self: true },
          ],
          overlap_acknowledged: false,
          channel: "ONLINE",
        }),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "DUPLICATE_SELF_REGISTRATION",
    );
  });

  it("createPaymentIntent blocks duplicate attendee rows in the same order with DUPLICATE_ATTENDEE_IN_ORDER", async () => {
    const now = new Date("2027-02-10T10:00:00.000Z");
    const ws1 = { id: 1, title: "WS1", date: "2027-02-12", start_time: "09:30:00", end_time: "12:30:00", fee_paise: 50000, capacity: 50, status: "OPEN" };
    const fakeTx = {
      execute: async () => ({ rows: [{ now }] }),
      select: () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          innerJoin: () => chain,
          where: () => chain,
          groupBy: () => Promise.resolve([]),
          orderBy: () => chain,
          limit: () => Promise.resolve([]),
          for: () => {
            if (tbl === "users") return Promise.resolve([{ email: "arun@ceg.edu", phone: "9876543210" }]);
            if (tbl === "workshops") return Promise.resolve([ws1]);
            return Promise.resolve([makeUpi({ upi_code: "1" })]);
          },
          then: (resolve: (v: unknown) => void) => resolve([]),
        };
        return chain;
      },
      update: () => ({ set: () => ({ where: () => Promise.resolve([]) }) }),
      insert: () => ({ values: () => ({ returning: async () => [{ id: "int-dup" }] }) }),
    };
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) => fn(fakeTx);

    await assert.rejects(
      () =>
        createPaymentIntent(7, {
          workshop_ids: [1],
          attendees: [
            { workshop_id: 1, attendee_name: "Arun", attendee_email: "arun@ceg.edu", attendee_phone: "9876543210", college: "CEG", is_self: true },
            { workshop_id: 1, attendee_name: "Arun", attendee_email: "ARUN@ceg.edu", attendee_phone: "9999999999", college: "CEG" },
          ],
          overlap_acknowledged: false,
          channel: "ONLINE",
        }),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "DUPLICATE_ATTENDEE_IN_ORDER",
    );

    await assert.rejects(
      () =>
        createPaymentIntent(7, {
          workshop_ids: [1],
          attendees: [
            { workshop_id: 1, attendee_name: "Arun", attendee_email: "arun@ceg.edu", attendee_phone: "9876543210", college: "CEG", is_self: true },
            { workshop_id: 1, attendee_name: "Alias", attendee_email: "other@ceg.edu", attendee_phone: "+91 9876543210", college: "CEG" },
          ],
          overlap_acknowledged: false,
          channel: "ONLINE",
        }),
      (err: unknown) => err instanceof WorkshopServiceError && err.code === "DUPLICATE_ATTENDEE_IN_ORDER",
    );
  });
});

describe("6. CSV reconciliation edge cases", () => {
  it("parses quoted commas, escaped quotes, ₹/Rs./INR formats, and rejects 3-decimal & negative amounts", () => {
    assert.deepEqual(parseCsvLine('"UPI,CR,123","O""Brien",499.00'), ["UPI,CR,123", 'O"Brien', "499.00"]);
    assert.equal(parseRupeesToPaise("499.00"), 49900);
    assert.equal(parseRupeesToPaise("499.50"), 49950);
    assert.equal(parseRupeesToPaise("499.5"), 49950);
    assert.equal(parseRupeesToPaise("499.500"), null);
    assert.equal(parseRupeesToPaise("-499.00"), null);
    assert.equal(parseRupeesToPaise("Rs. 1,499"), 149900);
    assert.equal(parseRupeesToPaise("INR 499.00"), 49900);
    assert.equal(parseRupeesToPaise("499.00 CR"), null);
  });

  it("parseBankCsvRows selects Credit Amount even when Debit Amount appears first", () => {
    const csv = [
      "Date,UTR,Debit Amount,Credit Amount",
      "2027-02-10,412345678901,0.00,499.00",
    ].join("\n");
    const res = parseBankCsvRows(csv);
    assert.equal(res.error, undefined);
    assert.equal(res.parsed[0]?.amount_paise, 49900);
  });

  it("parseBankCsvRows flags negative/reversal rows in conflicting_utrs", () => {
    const csv = [
      "UTR,Amount",
      "412345678901,499.00",
      "412345678901,-499.00",
    ].join("\n");
    const res = parseBankCsvRows(csv);
    assert.equal(res.parsed.length, 1);
    assert.equal(res.skipped_rows, 1);
    assert.deepEqual(res.conflicting_utrs, ["412345678901"]);
  });

  it("reconcileOrdersFromCsv excludes conflicting and reversed UTRs from auto-approve regardless of row order", async () => {
    const mockOrders = [
      { id: "ord-rej", pass_code: "RCH27-WS-REJ", utr_number: "412345678901", amount_paise: 49900, status: "REJECTED", buyer_name: "Arun" },
      { id: "ord-pen", pass_code: "RCH27-WS-PEN", utr_number: "412345678901", amount_paise: 49900, status: "PENDING", buyer_name: "Arun" },
      { id: "ord-mis", pass_code: "RCH27-WS-MIS", utr_number: "512345678902", amount_paise: 49900, status: "PENDING", buyer_name: "Bala" },
      { id: "ord-rev", pass_code: "RCH27-WS-REV", utr_number: "612345678903", amount_paise: 49900, status: "PENDING", buyer_name: "Chitra" },
    ];
    (db as unknown as Record<string, unknown>).select = () => {
      let tbl = "";
      const chain: Record<string, unknown> = {
        from: (t: unknown) => {
          tbl = tableNameOf(t);
          return chain;
        },
        where: () => chain,
        limit: () => Promise.resolve([makeUpi({ upi_code: "1", owner_admin_id: 9 })]),
        then: (resolve: (v: unknown) => void) =>
          resolve(tbl === "orders" ? mockOrders.filter((o) => o.status !== "REJECTED") : []),
      };
      return chain;
    };

    const csv = [
      "UTR,Narration,Credit",
      '412345678901,"CEG, Anna Univ",499.00',
      '412345678901,"Duplicate credit row",499.00',
      '512345678902,"Exact row BEFORE mismatch",499.00',
      '512345678902,"Short/over payment",499.50',
      '612345678903,"Credit row",499.00',
      '612345678903,"Reversal row",-499.00',
    ].join("\n");

    const res = await reconcileOrdersFromCsv(9, true, { upi_code: "1", csv_text: csv, mode: "preview" });
    const matchedIds = res.matched.map((m) => m.order_id);
    const mismatchIds = res.amount_mismatch.map((m) => m.order_id);

    // Clean PENDING order matched once; REJECTED ignored
    assert.deepEqual(matchedIds, ["ord-pen"]);
    assert.ok(!matchedIds.includes("ord-rej"));

    // Both conflicting exact+mismatch UTR (ord-mis) AND reversed UTR (ord-rev) excluded from matched and flagged!
    assert.ok(!matchedIds.includes("ord-mis"));
    assert.ok(!matchedIds.includes("ord-rev"));
    assert.ok(mismatchIds.includes("ord-mis"));
    assert.ok(mismatchIds.includes("ord-rev"));
  });

  it("sanity check: detectWorkshopOverlaps ignores adjacent boundary and different dates", () => {
    const a: SchedulableWorkshop = { id: 1, title: "A", date: "2027-02-12", start_time: "09:00", end_time: "12:00", fee_paise: 100 };
    const b: SchedulableWorkshop = { id: 2, title: "B", date: "2027-02-12", start_time: "12:00", end_time: "15:00", fee_paise: 100 };
    const c: SchedulableWorkshop = { id: 3, title: "C", date: "2027-02-13", start_time: "09:00", end_time: "12:00", fee_paise: 100 };
    assert.equal(detectWorkshopOverlaps([a, b, c]).length, 0);
  });

  it("helper sanity: querySqlString works on Drizzle SQL objects", () => {
    assert.equal(typeof querySqlString(sql`SELECT 1`), "string");
  });
});

describe("7. Superadmin workshop CRUD safeguards & SAVEPOINT deletion", () => {
  const now = new Date("2027-02-12T10:00:00.000Z");

  it("blocks non-privileged admins across all workshop management service methods", async () => {
    await assert.rejects(() => listManagedWorkshops(2, false), (e: unknown) => e instanceof WorkshopServiceError && e.statusCode === 403);
    await assert.rejects(
      () =>
        createWorkshop(2, false, {
          slug: "test-ws",
          title: "Test Workshop",
          description: "Valid long description.",
          format: "HANDS_ON",
          difficulty: "Intermediate",
          perks_json: [],
          syllabus_json: [],
          prerequisites_json: [],
          policies_json: [],
          coordinators_json: [],
          date: "2027-02-13",
          start_time: "10:00:00",
          end_time: "12:00:00",
          venue: "Hall 1",
          fee_paise: 10000,
          capacity: 30,
          status: "DRAFT",
        }),
      (e: unknown) => e instanceof WorkshopServiceError && e.statusCode === 403,
    );
    await assert.rejects(() => updateWorkshop(2, false, 1, { status: "CLOSED" }), (e: unknown) => e instanceof WorkshopServiceError && e.statusCode === 403);
    await assert.rejects(() => deleteWorkshop(2, false, 1), (e: unknown) => e instanceof WorkshopServiceError && e.statusCode === 403);
  });

  it("maps PG 23505 duplicate slug on createWorkshop -> 409 DUPLICATE_WORKSHOP_SLUG", async () => {
    (db as unknown as Record<string, unknown>).insert = () => ({
      values: () => ({
        returning: async () => {
          throw makePgError("23505", "workshops_slug_key");
        },
      }),
    });

    await assert.rejects(
      () =>
        createWorkshop(1, true, {
          slug: "dup-slug",
          title: "Dup Workshop",
          description: "Valid long description.",
          format: "HANDS_ON",
          difficulty: "Intermediate",
          perks_json: [],
          syllabus_json: [],
          prerequisites_json: [],
          policies_json: [],
          coordinators_json: [],
          date: "2027-02-13",
          start_time: "10:00:00",
          end_time: "12:00:00",
          venue: "Hall 1",
          fee_paise: 10000,
          capacity: 30,
          status: "DRAFT",
        }),
      (e: unknown) =>
        e instanceof WorkshopServiceError &&
        e.statusCode === 409 &&
        e.code === "DUPLICATE_WORKSHOP_SLUG",
    );
  });

  it("updateWorkshop enforces merged end_time > start_time and capacity >= committed_seats", async () => {
    const existing = {
      id: 7,
      slug: "ws-7",
      title: "Workshop 7",
      start_time: "10:00:00",
      end_time: "13:00:00",
      capacity: 50,
    };
    const makeTx = (committedSeats: number) => ({
      execute: async () => ({ rows: [{ now }] }),
      select: () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          innerJoin: () => chain,
          where: () => chain,
          for: () => Promise.resolve([existing]),
          then: (resolve: (v: unknown) => void) => {
            if (tbl === "order_attendees") return resolve([{ cnt: committedSeats }]);
            return resolve([]);
          },
        };
        return chain;
      },
    });

    // Setting start_time = 14:00 against existing end_time = 13:00 -> 400 INVALID_TIME_RANGE
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeTx(0));
    await assert.rejects(
      () => updateWorkshop(1, true, 7, { start_time: "14:00:00" }),
      (e: unknown) =>
        e instanceof WorkshopServiceError &&
        e.statusCode === 400 &&
        e.code === "INVALID_TIME_RANGE",
    );

    // Reducing capacity to 3 when 5 seats are registered/pending -> 409 CAPACITY_BELOW_OCCUPIED
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeTx(5));
    await assert.rejects(
      () => updateWorkshop(1, true, 7, { capacity: 3 }),
      (e: unknown) =>
        e instanceof WorkshopServiceError &&
        e.statusCode === 409 &&
        e.code === "CAPACITY_BELOW_OCCUPIED",
    );
  });

  it("deleteWorkshop blocks linked orders, active holds, catches concurrent 23503 in SAVEPOINT, and deletes clean unused rows", async () => {
    const existing = { id: 9, slug: "unused-ws", title: "Unused Workshop" };

    const makeExec = (opts: { linked: number; holds: number; throw23503?: boolean; onDelete?: () => void }): Record<string, unknown> => ({
      execute: async (q: unknown) => {
        const s = querySqlString(q);
        if (s.includes("jsonb_array_elements")) return { rows: [{ cnt: opts.holds }] };
        return { rows: [{ now }] };
      },
      transaction: async (fn: (sp: unknown) => unknown) => fn(makeExec(opts)),
      select: () => {
        let tbl = "";
        const chain: Record<string, unknown> = {
          from: (t: unknown) => {
            tbl = tableNameOf(t);
            return chain;
          },
          where: () => chain,
          for: () => Promise.resolve([existing]),
          then: (resolve: (v: unknown) => void) => {
            if (tbl === "order_attendees") return resolve([{ total: opts.linked }]);
            return resolve([]);
          },
        };
        return chain;
      },
      delete: () => ({
        where: async () => {
          if (opts.throw23503) throw makePgError("23503", "order_attendees_workshop_id_fkey");
          opts.onDelete?.();
          return [];
        },
      }),
    });

    // Linked orders -> 409 WORKSHOP_HAS_ORDERS
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeExec({ linked: 2, holds: 0 }));
    await assert.rejects(
      () => deleteWorkshop(1, true, 9),
      (e: unknown) => e instanceof WorkshopServiceError && e.statusCode === 409 && e.code === "WORKSHOP_HAS_ORDERS",
    );

    // Active holds -> 409 WORKSHOP_HAS_ACTIVE_HOLDS
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeExec({ linked: 0, holds: 1 }));
    await assert.rejects(
      () => deleteWorkshop(1, true, 9),
      (e: unknown) => e instanceof WorkshopServiceError && e.statusCode === 409 && e.code === "WORKSHOP_HAS_ACTIVE_HOLDS",
    );

    // Concurrent 23503 race caught inside SAVEPOINT -> 409 WORKSHOP_HAS_ORDERS
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeExec({ linked: 0, holds: 0, throw23503: true }));
    await assert.rejects(
      () => deleteWorkshop(1, true, 9),
      (e: unknown) => e instanceof WorkshopServiceError && e.statusCode === 409 && e.code === "WORKSHOP_HAS_ORDERS",
    );

    // Clean unused workshop deletes successfully
    let deleted = false;
    (db as unknown as Record<string, unknown>).transaction = async (fn: (tx: unknown) => unknown) =>
      fn(makeExec({ linked: 0, holds: 0, onDelete: () => { deleted = true; } }));
    const res = await deleteWorkshop(1, true, 9);
    assert.equal(deleted, true);
    assert.equal(res.deleted, true);
    assert.equal(res.slug, "unused-ws");
  });
});
