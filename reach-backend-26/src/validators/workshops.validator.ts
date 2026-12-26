import { z } from "zod";

const phoneRegex = /^[+]?[\d\s()-]{8,20}$/;
const utrRegex = /^\d{12}$/;
const upiIdRegex = /^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9.-]{2,64}$/;

function hasEnoughDigits(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 15;
}

const controlCharRegex = /[\u0000-\u001f\u007f\\]/;

export function isSafeQrImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || controlCharRegex.test(trimmed)) return false;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return false;
    if (/%(?:00|2f|5c|252f|255c|2500)/i.test(trimmed)) return false;
    if (/(^|\/)\.\.(\/|$)/.test(trimmed)) return false;
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return false;
    if (/%(?:00|2500|252f|255c)/i.test(trimmed)) return false;
    if (/(?:^|\/|%2f)(?:\.\.|%2e%2e|%2e\.|\.%2e)(?:\/|%2f|$)/i.test(parsed.pathname)) {
      return false;
    }
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      process.env.NODE_ENV !== "production"
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export const attendeeDraftSchema = z.object({
  workshop_id: z.number().int().positive("Invalid workshop ID"),
  attendee_name: z.string().trim().min(2, "Attendee name is required").max(150),
  attendee_email: z.string().trim().email("Valid attendee email is required").max(255),
  attendee_phone: z
    .string()
    .trim()
    .regex(phoneRegex, "Valid attendee phone number is required")
    .refine(hasEnoughDigits, "Phone number must contain 8 to 15 digits")
    .max(20),
  college: z.string().trim().min(2, "College name is required").max(150),
  is_self: z.boolean().optional(),
});

export const createPaymentIntentSchema = z
  .object({
    workshop_ids: z
      .array(z.number().int().positive())
      .length(
        1,
        "Each order must target a single workshop. Use bulk seats to register multiple attendees.",
      ),
    attendees: z
      .array(attendeeDraftSchema)
      .min(1, "Add at least one attendee")
      .max(25, "Maximum 25 seats per order"),
    overlap_acknowledged: z.boolean().optional().default(false),
    channel: z.enum(["ONLINE", "ONSITE"]).optional().default("ONLINE"),
  })
  .superRefine((data, ctx) => {
    const targetId = data.workshop_ids[0];
    data.attendees.forEach((att, idx) => {
      if (att.workshop_id !== targetId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["attendees", idx, "workshop_id"],
          message: "All attendees in an order must belong to the selected workshop",
        });
      }
    });
  });

export const submitOrderSchema = z.object({
  intent_id: z.string().uuid("Invalid payment intent ID"),
  idempotency_key: z.string().uuid("Invalid idempotency key"),
  buyer_name: z.string().trim().min(2, "Buyer name is required").max(150),
  buyer_email: z.string().trim().email("Valid buyer email is required").max(255),
  buyer_phone: z
    .string()
    .trim()
    .regex(phoneRegex, "Valid buyer phone number is required")
    .refine(hasEnoughDigits, "Phone number must contain 8 to 15 digits")
    .max(20),
  sender_upi_id: z
    .string()
    .trim()
    .regex(upiIdRegex, "Enter a valid sender UPI ID (e.g. name@okaxis)")
    .max(150),
  utr_number: z
    .string()
    .trim()
    .regex(utrRegex, "UTR must be exactly 12 digits"),
});

export const adminOrdersQuerySchema = z.object({
  upi_code: z.string().trim().max(32).optional(),
  status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(),
  workshop_id: z.coerce.number().int().positive().optional(),
  channel: z.enum(["ONLINE", "ONSITE"]).optional(),
  scope: z.enum(["mine", "all"]).optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(100),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export const updateOrderStatusSchema = z
  .object({
    status: z.enum(["APPROVED", "REJECTED"]),
    rejection_reason: z.string().trim().max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.status === "REJECTED" &&
      (!data.rejection_reason || data.rejection_reason.trim().length < 3)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["rejection_reason"],
        message: "Provide a rejection reason (at least 3 characters)",
      });
    }
  });

export const reconcileCsvSchema = z.object({
  upi_code: z.string().trim().min(1, "UPI code is required").max(32),
  csv_text: z.string().min(1, "CSV content is required").max(800_000, "CSV is too large"),
  mode: z.enum(["preview", "commit"]).default("preview"),
});

export const createUpiAccountSchema = z.object({
  upi_code: z
    .string()
    .trim()
    .min(1, "UPI code is required")
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/, "UPI code may only contain letters, numbers, - and _"),
  owner_name: z.string().trim().min(2, "Owner name is required").max(150),
  owner_admin_id: z.number().int().positive().nullable().optional(),
  upi_id: z
    .string()
    .trim()
    .regex(upiIdRegex, "Enter a valid UPI VPA (e.g. coordinator@okhdfcbank)")
    .max(150),
  qr_image_url: z
    .string()
    .trim()
    .min(1, "QR image URL is required")
    .max(2000)
    .refine(isSafeQrImageUrl, "QR image URL must use https:, http:, or a relative / path"),
  channel: z.enum(["ONLINE", "ONSITE", "BOTH"]).optional().default("ONLINE"),
  daily_txn_cap: z.number().int().min(1).max(500).optional().default(15),
  daily_amount_cap_paise: z.number().int().min(100).max(500_000_000).optional().default(4_000_000),
  status: z
    .enum(["ACTIVE", "PAUSED", "EXHAUSTED", "ARCHIVED", "EMERGENCY_DISABLED"])
    .optional()
    .default("ACTIVE"),
});

export const updateUpiAccountSchema = z.object({
  owner_name: z.string().trim().min(2).max(150).optional(),
  owner_admin_id: z.number().int().positive().nullable().optional(),
  upi_id: z
    .string()
    .trim()
    .regex(upiIdRegex, "Enter a valid UPI VPA")
    .max(150)
    .optional(),
  qr_image_url: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .refine(isSafeQrImageUrl, "QR image URL must use https:, http:, or a relative / path")
    .optional(),
  channel: z.enum(["ONLINE", "ONSITE", "BOTH"]).optional(),
  daily_txn_cap: z.number().int().min(1).max(500).optional(),
  daily_amount_cap_paise: z.number().int().min(100).max(500_000_000).optional(),
  status: z
    .enum(["ACTIVE", "PAUSED", "EXHAUSTED", "ARCHIVED", "EMERGENCY_DISABLED"])
    .optional(),
});

export type CreatePaymentIntentInput = z.infer<typeof createPaymentIntentSchema>;
export type SubmitOrderInput = z.infer<typeof submitOrderSchema>;
export type AdminOrdersQueryInput = z.infer<typeof adminOrdersQuerySchema>;
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;
export type ReconcileCsvInput = z.infer<typeof reconcileCsvSchema>;
export type CreateUpiAccountInput = z.infer<typeof createUpiAccountSchema>;
export type UpdateUpiAccountInput = z.infer<typeof updateUpiAccountSchema>;
