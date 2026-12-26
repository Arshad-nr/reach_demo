import crypto from "node:crypto";

export interface SchedulableWorkshop {
  id: number;
  title: string;
  date: string;
  start_time: string;
  end_time: string;
  fee_paise: number;
}

export interface WorkshopOverlapPair {
  workshop_a_id: number;
  workshop_a_title: string;
  workshop_b_id: number;
  workshop_b_title: string;
  date: string;
  start_a: string;
  end_a: string;
  start_b: string;
  end_b: string;
}

export interface DiscountRuleRecord {
  id: number;
  name: string;
  rule_type: "COMBO_WORKSHOPS" | "GROUP_SEATS";
  min_qty: number;
  applicable_workshop_ids: number[];
  discount_paise: number | null;
  fixed_bundle_price_paise: number | null;
  is_active: boolean;
}

export interface PricingAttendeeSeat {
  workshop_id: number;
  attendee_email: string;
  attendee_phone: string;
}

export interface PricingResult {
  subtotal_paise: number;
  discount_paise: number;
  total_paise: number;
  applied_rule: {
    id: number;
    name: string;
    rule_type: "COMBO_WORKSHOPS" | "GROUP_SEATS";
    discount_paise: number;
  } | null;
}

export interface UpiAccountCandidate {
  id: number;
  upi_code: string;
  owner_name: string;
  owner_admin_id: number | null;
  upi_id: string;
  qr_image_url: string;
  channel: "ONLINE" | "ONSITE" | "BOTH";
  daily_txn_cap: number;
  daily_amount_cap_paise: number;
  status: "ACTIVE" | "PAUSED" | "EXHAUSTED" | "ARCHIVED" | "EMERGENCY_DISABLED";
}

export interface UpiLoadSnapshot {
  approved_24h: number;
  pending_24h: number;
  active_holds: number;
  approved_amount_24h_paise: number;
  pending_amount_24h_paise: number;
  active_hold_amount_paise: number;
}

export interface ParsedCsvRow {
  row_number: number;
  utr_number: string;
  amount_paise: number;
}

export function timeToMinutes(timeStr: string): number {
  const parts = String(timeStr || "").trim().split(":");
  const hours = Number.parseInt(parts[0] || "0", 10);
  const minutes = Number.parseInt(parts[1] || "0", 10);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return 0;
  return hours * 60 + minutes;
}

export function workshopsOverlap(
  a: Pick<SchedulableWorkshop, "date" | "start_time" | "end_time">,
  b: Pick<SchedulableWorkshop, "date" | "start_time" | "end_time">,
): boolean {
  if (String(a.date).slice(0, 10) !== String(b.date).slice(0, 10)) {
    return false;
  }
  const startA = timeToMinutes(a.start_time);
  const endA = timeToMinutes(a.end_time);
  const startB = timeToMinutes(b.start_time);
  const endB = timeToMinutes(b.end_time);
  return startA < endB && endA > startB;
}

export function detectWorkshopOverlaps(
  selectedWorkshops: SchedulableWorkshop[],
): WorkshopOverlapPair[] {
  const uniqueMap = new Map<number, SchedulableWorkshop>();
  for (const ws of selectedWorkshops) {
    uniqueMap.set(ws.id, ws);
  }
  const list = Array.from(uniqueMap.values()).sort((a, b) => a.id - b.id);
  const overlaps: WorkshopOverlapPair[] = [];

  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i];
      const b = list[j];
      if (workshopsOverlap(a, b)) {
        overlaps.push({
          workshop_a_id: a.id,
          workshop_a_title: a.title,
          workshop_b_id: b.id,
          workshop_b_title: b.title,
          date: String(a.date).slice(0, 10),
          start_a: String(a.start_time).slice(0, 5),
          end_a: String(a.end_time).slice(0, 5),
          start_b: String(b.start_time).slice(0, 5),
          end_b: String(b.end_time).slice(0, 5),
        });
      }
    }
  }
  return overlaps;
}

export function calculatePricing(
  workshopList: SchedulableWorkshop[],
  attendees: PricingAttendeeSeat[],
  rules: DiscountRuleRecord[],
): PricingResult {
  const wsMap = new Map<number, SchedulableWorkshop>();
  for (const ws of workshopList) {
    wsMap.set(ws.id, ws);
  }

  let subtotalPaise = 0;
  for (const seat of attendees) {
    const ws = wsMap.get(seat.workshop_id);
    if (ws) subtotalPaise += ws.fee_paise;
  }

  let bestDiscountPaise = 0;
  let bestRule: PricingResult["applied_rule"] = null;

  for (const rule of rules) {
    // Product policy: ONLY single-workshop GROUP_SEATS bulk rules apply during checkout
    // (legacy COMBO_WORKSHOPS rows remain safely in DB without affecting checkout pricing).
    if (!rule.is_active || rule.rule_type !== "GROUP_SEATS") continue;
    const applicableSet =
      Array.isArray(rule.applicable_workshop_ids) && rule.applicable_workshop_ids.length > 0
        ? new Set(rule.applicable_workshop_ids)
        : null;

    const matchingSeats = attendees.filter(
      (seat) => !applicableSet || applicableSet.has(seat.workshop_id),
    );
    if (matchingSeats.length < rule.min_qty) continue;

    let candidateDiscount = 0;

    // Count seats per applicable workshop (must hit min_qty in the same workshop)
    const seatsByWorkshop = new Map<number, number>();
    for (const seat of matchingSeats) {
      seatsByWorkshop.set(
        seat.workshop_id,
        (seatsByWorkshop.get(seat.workshop_id) ?? 0) + 1,
      );
    }
    for (const [wsId, count] of seatsByWorkshop.entries()) {
      if (count < rule.min_qty) continue;
      const unitFee = wsMap.get(wsId)?.fee_paise ?? 0;
      if (rule.fixed_bundle_price_paise != null) {
        const bundleCount = Math.floor(count / rule.min_qty);
        const bundleBase = unitFee * rule.min_qty;
        if (bundleBase > rule.fixed_bundle_price_paise) {
          candidateDiscount += bundleCount * (bundleBase - rule.fixed_bundle_price_paise);
        }
      } else if (rule.discount_paise != null && rule.discount_paise > 0) {
        const bundleCount = Math.floor(count / rule.min_qty);
        candidateDiscount += bundleCount * rule.discount_paise;
      }
    }

    const cappedDiscount = Math.min(subtotalPaise, Math.max(0, candidateDiscount));
    if (cappedDiscount > bestDiscountPaise) {
      bestDiscountPaise = cappedDiscount;
      bestRule = {
        id: rule.id,
        name: rule.name,
        rule_type: rule.rule_type,
        discount_paise: cappedDiscount,
      };
    }
  }

  return {
    subtotal_paise: subtotalPaise,
    discount_paise: bestDiscountPaise,
    total_paise: Math.max(0, subtotalPaise - bestDiscountPaise),
    applied_rule: bestRule,
  };
}

export function selectOptimalUpiAccount(
  candidates: UpiAccountCandidate[],
  loadMap: Map<string, UpiLoadSnapshot>,
  expectedAmountPaise: number,
  excludedCodes: string[],
  channel: "ONLINE" | "ONSITE",
): UpiAccountCandidate | null {
  if (!Number.isFinite(expectedAmountPaise) || expectedAmountPaise < 0) {
    return null;
  }
  const excludedSet = new Set(excludedCodes);

  const eligible = candidates
    .filter((acc) => {
      if (acc.status !== "ACTIVE") return false;
      if (acc.channel !== "BOTH" && acc.channel !== channel) return false;
      if (excludedSet.has(acc.upi_code)) return false;

      const load = loadMap.get(acc.upi_code) ?? emptyLoad();
      const txnLoad = load.approved_24h + load.pending_24h + load.active_holds;
      const amountLoad =
        load.approved_amount_24h_paise +
        load.pending_amount_24h_paise +
        load.active_hold_amount_paise;

      if (txnLoad >= acc.daily_txn_cap) return false;
      if (amountLoad + expectedAmountPaise > acc.daily_amount_cap_paise) {
        return false;
      }
      return true;
    })
    .map((acc) => {
      const load = loadMap.get(acc.upi_code) ?? emptyLoad();
      const txnLoad = load.approved_24h + load.pending_24h + load.active_holds;
      const amountLoad =
        load.approved_amount_24h_paise +
        load.pending_amount_24h_paise +
        load.active_hold_amount_paise;
      const ratio = txnLoad / Math.max(1, acc.daily_txn_cap);
      return { acc, txnLoad, amountLoad, ratio };
    })
    .sort((a, b) => {
      if (a.ratio !== b.ratio) return a.ratio - b.ratio;
      if (a.txnLoad !== b.txnLoad) return a.txnLoad - b.txnLoad;
      if (a.amountLoad !== b.amountLoad) return a.amountLoad - b.amountLoad;
      return a.acc.upi_code.localeCompare(b.acc.upi_code, undefined, { numeric: true });
    });

  return eligible[0]?.acc ?? null;
}

export function emptyLoad(): UpiLoadSnapshot {
  return {
    approved_24h: 0,
    pending_24h: 0,
    active_holds: 0,
    approved_amount_24h_paise: 0,
    pending_amount_24h_paise: 0,
    active_hold_amount_paise: 0,
  };
}

export function normalizePhone(phone: string): string {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function generatePassCode(): string {
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `RCH27-WS-${suffix}`;
}

export function isValidUtr(utr: string): boolean {
  return /^\d{12}$/.test(String(utr || "").trim());
}

export function isNegativeOrDebitAmount(raw: string): boolean {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return false;
  // Leading minus: "-500", "- 500", "-₹500", "-Rs.500"
  if (/^-/.test(trimmed)) return true;
  // Currency-before-minus: "₹-500", "₹ -500", "Rs.-500", "INR -500"
  if (/^(?:₹|inr|rs\.?)\s*-/i.test(trimmed)) return true;
  // Accounting parentheses: "(500.00)", "(₹500)", "(1,250.50)"
  if (/^\(\s*(?:₹|inr|rs\.?)?\s*[\d,.]+\s*\)$/i.test(trimmed)) return true;
  // Trailing debit markers: "500.00 DR", "500.00DR", "500.00 debit"
  if (/(?:\b(?:dr|debit)\.?|\d\s*dr\.?)$/i.test(trimmed)) return true;
  return false;
}

export function parseRupeesToPaise(raw: string): number | null {
  if (isNegativeOrDebitAmount(raw)) return null;
  const cleaned = String(raw || "")
    .replace(/₹|INR|Rs\.?/gi, "")
    .replace(/,/g, "")
    .replace(/\s+/g, "")
    .trim();
  if (!cleaned) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const rupees = Number.parseInt(match[1], 10);
  const paisePart = (match[2] || "").padEnd(2, "0");
  const paise = Number.parseInt(paisePart || "0", 10);
  if (!Number.isFinite(rupees) || !Number.isFinite(paise)) return null;
  return rupees * 100 + paise;
}

export function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export interface ParsedBankCsvResult {
  parsed: ParsedCsvRow[];
  conflicting_utrs: string[];
  skipped_rows: number;
  error?: string;
}

function splitCsvRecords(normalized: string): string[] {
  const records: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '"') {
      if (inQuotes && normalized[i + 1] === '"') {
        current += '""';
        i += 1;
      } else {
        inQuotes = !inQuotes;
        current += ch;
      }
      continue;
    }
    if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && normalized[i + 1] === "\n") i += 1;
      if (current.trim().length > 0) records.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) records.push(current.trim());
  return records;
}

function isDebitHeader(header: string): boolean {
  return /\b(debit|dr|withdrawal|paid out)\b/.test(header);
}

function isCreditHeader(header: string): boolean {
  return /\b(credit|cr|deposit)\b/.test(header);
}

export function parseBankCsvRows(csvText: string): ParsedBankCsvResult {
  const normalized = String(csvText || "").replace(/^\uFEFF/, "").trim();
  if (!normalized) {
    return { parsed: [], conflicting_utrs: [], skipped_rows: 0, error: "CSV is empty" };
  }

  const lines = splitCsvRecords(normalized);

  if (lines.length < 2) {
    return {
      parsed: [],
      conflicting_utrs: [],
      skipped_rows: 0,
      error: "CSV must include a header row and at least one transaction row",
    };
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().trim());

  const utrExact = headers.findIndex((h) =>
    ["utr", "utr_number", "utr no", "rrn", "txn_id", "transaction_id", "ref no", "upi ref", "reference", "ref"].includes(h),
  );
  const utrPartial = headers.findIndex(
    (h) =>
      !h.includes("refund") &&
      !h.includes("preferred") &&
      ["utr", "rrn", "upi ref", "txn_id", "transaction_id", "ref no"].some((key) =>
        h.includes(key),
      ),
  );
  const utrIndex = utrExact >= 0 ? utrExact : utrPartial;

  const narrationIndex = headers.findIndex((h) =>
    ["narration", "description", "particulars", "remarks"].some((key) =>
      h.includes(key),
    ),
  );
  const amountPaiseIndex = headers.findIndex((h) => h === "amount_paise");
  const creditAmountIndex = headers.findIndex(
    (h) => isCreditHeader(h) && !isDebitHeader(h),
  );
  const genericAmountIndex = headers.findIndex(
    (h) =>
      !isDebitHeader(h) &&
      ["amount", "txn amount", "value"].some((key) => h === key || h.includes(key)),
  );
  const amountRupeeIndex = creditAmountIndex >= 0 ? creditAmountIndex : genericAmountIndex;

  if (utrIndex === -1 && narrationIndex === -1) {
    return {
      parsed: [],
      conflicting_utrs: [],
      skipped_rows: lines.length - 1,
      error: "CSV header must contain a UTR/Reference or Narration column",
    };
  }
  if (amountPaiseIndex === -1 && amountRupeeIndex === -1) {
    return {
      parsed: [],
      conflicting_utrs: [],
      skipped_rows: lines.length - 1,
      error: "CSV header must contain a Credit/Amount column",
    };
  }

  const parsed: ParsedCsvRow[] = [];
  const negativeUtrs = new Set<string>();
  let skippedRows = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const cells = parseCsvLine(lines[i]);
    let utrCandidate = utrIndex >= 0 ? String(cells[utrIndex] || "").trim() : "";
    if (!isValidUtr(utrCandidate) && narrationIndex >= 0) {
      const match = /\b(\d{12})\b/.exec(String(cells[narrationIndex] || ""));
      if (match) utrCandidate = match[1];
    }

    let rawAmount = "";
    let amountPaise: number | null = null;
    if (amountPaiseIndex >= 0) {
      rawAmount = String(cells[amountPaiseIndex] || "").trim();
      if (isNegativeOrDebitAmount(rawAmount) && isValidUtr(utrCandidate)) {
        negativeUtrs.add(utrCandidate);
        skippedRows += 1;
        continue;
      }
      if (/^\d+$/.test(rawAmount)) {
        amountPaise = Number.parseInt(rawAmount, 10);
      }
    } else if (amountRupeeIndex >= 0) {
      rawAmount = String(cells[amountRupeeIndex] || "").trim();
      if (isNegativeOrDebitAmount(rawAmount) && isValidUtr(utrCandidate)) {
        negativeUtrs.add(utrCandidate);
        skippedRows += 1;
        continue;
      }
      amountPaise = parseRupeesToPaise(rawAmount);
    }

    if (!isValidUtr(utrCandidate) || amountPaise == null || amountPaise < 0) {
      skippedRows += 1;
      continue;
    }

    parsed.push({
      row_number: i + 1,
      utr_number: utrCandidate,
      amount_paise: amountPaise,
    });
  }

  return {
    parsed,
    conflicting_utrs: Array.from(negativeUtrs),
    skipped_rows: skippedRows,
  };
}
