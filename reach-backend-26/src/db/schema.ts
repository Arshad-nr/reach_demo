import {
  pgTable,
  pgEnum,
  bigserial,
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  serial,
  smallint,
  text,
  time,
  timestamp,
  uuid,
  varchar,
  primaryKey,
  unique,
  uniqueIndex,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const genderEnum = pgEnum("gender", ["Male", "Female", "Other"]);

const adminPositionEnum = pgEnum("admin_position", [
  "Executive",
  "Office Bearer",
  "Joint Secretary",
  "Co-ordinator",
]);

const eventTypeEnum = pgEnum("event_type", ["Tech", "Non-Tech"]);

const users = pgTable("users", {
  user_id: bigserial("user_id", {
    mode: "number",
  }).primaryKey(),

  csea_code: varchar("csea_code", {
    length: 6,
  }).unique(),

  register_number: varchar("register_number", {
    length: 30,
  }).notNull(),

  full_name: varchar("full_name", {
    length: 150,
  }).notNull(),

  email: varchar("email", {
    length: 255,
  })
    .notNull()
    .unique(),

  phone: varchar("phone", {
    length: 15,
  }).notNull(),

  college: varchar("college", {
    length: 150,
  }).notNull(),

  department: varchar("department", {
    length: 100,
  }).notNull(),

  year: smallint("year").notNull(),

  gender: genderEnum("gender"),

  password_hash: text("password_hash").notNull(),

  created_at: timestamp("created_at", {
    withTimezone: true,
  })
    .notNull()
    .defaultNow(),

  updated_at: timestamp("updated_at", {
    withTimezone: true,
  }),
});

const admins = pgTable("admins", {
  admin_id: bigserial("admin_id", {
    mode: "number",
  }).primaryKey(),

  name: varchar("name", {
    length: 100,
  }).notNull(),

  email: varchar("email", {
    length: 255,
  })
    .notNull()
    .unique(),

  password_hash: text("password_hash").notNull(),

  position: adminPositionEnum("position").notNull(),

  domain: text("domain"),

  privileged: boolean("privileged").default(false).notNull(),
});

const events = pgTable("events", {
  event_id: bigint("event_id", {
    mode: "number",
  }).primaryKey(),

  event_name: varchar("event_name", {
    length: 150,
  }).notNull(),

  description: text("description"),

  max_team_size: integer("max_team_size").default(1),

  event_type: eventTypeEnum("event_type"),

  prize: integer("prize"),

  contact: jsonb("contact"),
});

const round = pgTable(
  "round",
  {
    event_id: bigint("event_id", {
      mode: "number",
    }).notNull(),

    round_num: integer("round_num").notNull(),

    date: date("date"),

    start_time: time("start_time"),

    end_time: time("end_time"),

    venue: varchar("venue", {
      length: 100,
    }),
  },

  (table) => ({
    pk: primaryKey({
      columns: [table.event_id, table.round_num],
    }),

    eventFk: foreignKey({
      columns: [table.event_id],

      foreignColumns: [events.event_id],

      name: "round_event_id_fkey",
    }),
  }),
);

const adminAccess = pgTable(
  "admin_access",
  {
    admin_id: bigint("admin_id", {
      mode: "number",
    }),

    event_id: bigint("event_id", {
      mode: "number",
    }),

    access_granted_by: bigint("access_granted_by", {
      mode: "number",
    }),

    access_granted_at: timestamp("access_granted_at", {
      withTimezone: true,
    }),
  },

  (table) => ({
    uniqueAdminEvent: unique("admin_access_admin_id_event_id_key").on(
      table.admin_id,
      table.event_id,
    ),

    adminFk: foreignKey({
      columns: [table.admin_id],

      foreignColumns: [admins.admin_id],

      name: "admin_access_admin_id_fkey",
    }),

    eventFk: foreignKey({
      columns: [table.event_id],

      foreignColumns: [events.event_id],

      name: "admin_access_event_id_fkey",
    }),

    grantedByFk: foreignKey({
      columns: [table.access_granted_by],

      foreignColumns: [admins.admin_id],

      name: "admin_access_access_granted_by_fkey",
    }),
  }),
);

const eventParticipation = pgTable(
  "event_participation",
  {
    event_id: bigint("event_id", {
      mode: "number",
    }).notNull(),

    user_id: bigint("user_id", {
      mode: "number",
    }).notNull(),

    team_no: integer("team_no"),

    created_by_admin_id: bigint("created_by_admin_id", {
      mode: "number",
    }).notNull(),

    created_at: timestamp("created_at", {
      withTimezone: true,
    }).notNull(),
  },

  (table) => ({
    pk: primaryKey({
      columns: [table.event_id, table.user_id],
    }),

    eventFk: foreignKey({
      columns: [table.event_id],

      foreignColumns: [events.event_id],

      name: "event_participation_event_id_fkey",
    }),

    userFk: foreignKey({
      columns: [table.user_id],

      foreignColumns: [users.user_id],

      name: "event_participation_user_id_fkey",
    }),

    createdByAdminFk: foreignKey({
      columns: [table.created_by_admin_id],

      foreignColumns: [admins.admin_id],

      name: "event_participation_created_by_admin_id_fkey",
    }),
  }),
);

const participationGarbage = pgTable("participation_garbage", {
  garbage_id: bigserial("garbage_id", {
    mode: "number",
  }).primaryKey(),

  event_id: bigint("event_id", {
    mode: "number",
  }).notNull(),

  user_id: bigint("user_id", {
    mode: "number",
  }).notNull(),

  team_no: integer("team_no"),

  deleted_by_admin_id: bigint("deleted_by_admin_id", {
    mode: "number",
  }).notNull(),

  deleted_at: timestamp("deleted_at", {
    withTimezone: true,
  }).notNull(),
});

const winners = pgTable(
  "winners",
  {
    event_id: bigint("event_id", {
      mode: "number",
    }).notNull(),

    user_id: bigint("user_id", {
      mode: "number",
    }).notNull(),

    position: smallint("position").notNull(),

    awarded_at: timestamp("awarded_at", {
      withTimezone: true,
    }),
    awarded_by_admin_id: bigint("awarded_by_admin_id", {
      mode: "number",
    })
  },

  (table) => ({
    pk: primaryKey({
      columns: [table.event_id, table.user_id],
    }),

    eventFk: foreignKey({
      columns: [table.event_id],

      foreignColumns: [events.event_id],

      name: "winners_event_id_fkey",
    }),

    userFk: foreignKey({
      columns: [table.user_id],

      foreignColumns: [users.user_id],

      name: "winners_user_id_fkey",
    }),
    awardedByAdminFk: foreignKey({
      columns: [table.awarded_by_admin_id],

      foreignColumns: [admins.admin_id],

      name: "winners_awarded_by_admin_fkey",
    }),
  }),
);

const teamsMarks = pgTable(
  "teams_marks",
  {
    event_id: bigint("event_id", {
      mode: "number",
    }).notNull(),

    team_no: integer("team_no").notNull(),

    marks: numeric("marks", { precision: 5, scale: 2 }).default("0"),

    updated_at: timestamp("updated_at", {
      withTimezone: true,
    }).defaultNow(),
  },

  (table) => ({
    pk: primaryKey({
      columns: [table.event_id, table.team_no],
      name: "event_teams_pkey",
    }),

    eventFk: foreignKey({
      columns: [table.event_id],
      foreignColumns: [events.event_id],
      name: "event_teams_event_id_fkey",
    }).onDelete("cascade"),
  }),
);
const r2Participation = pgTable(
  "round_two",
  {
    event_id: bigint("event_id", {
      mode: "number",
    }).notNull(),

    user_id: bigint("user_id", {
      mode: "number",
    }).notNull(),

    team_no: integer("team_no"),

    created_by_admin_id: bigint("created_by_admin_id", {
      mode: "number",
    }).notNull(),

    created_at: timestamp("created_at", {
      withTimezone: true,
    }).notNull(),
  },

  (table) => ({
    pk: primaryKey({
      columns: [table.event_id, table.user_id],
    }),

    eventFk: foreignKey({
      columns: [table.event_id],

      foreignColumns: [events.event_id],

      name: "r2_event_id_fkey",
    }),

    userFk: foreignKey({
      columns: [table.user_id],

      foreignColumns: [users.user_id],

      name: "r2_user_id_fkey",
    }),

    createdByAdminFk: foreignKey({
      columns: [table.created_by_admin_id],

      foreignColumns: [admins.admin_id],

      name: "r2_admin_id_fkey",
    }),
  }),
);
const r2Garbage = pgTable("round_two_garbage", {
  r2_garbage_id: bigserial("r2_garbage_id", {
    mode: "number",
  }).primaryKey(),

  event_id: bigint("event_id", {
    mode: "number",
  }).notNull(),

  user_id: bigint("user_id", {
    mode: "number",
  }).notNull(),

  team_no: integer("team_no"),

  deleted_by_admin_id: bigint("deleted_by_admin_id", {
    mode: "number",
  }).notNull(),

  deleted_at: timestamp("deleted_at", {
    withTimezone: true,
  }).notNull(),
});

const winnersGarbage = pgTable("winners_garbage", {
  win_garbage_id: bigserial("win_garbage_id", {
    mode: "number",
  }).primaryKey(),

  event_id: bigint("event_id", {
    mode: "number",
  }).notNull(),

  user_id: bigint("user_id", {
    mode: "number",
  }).notNull(),

  position: smallint("position").notNull(),

  deleted_by_admin_id: bigint("deleted_by_admin_id", {
    mode: "number",
  }).notNull(),

  deleted_at: timestamp("deleted_at", {
    withTimezone: true,
  }).notNull(),
});

// ── REACH'27 Workshop Module ────────────────────────────────────────────────

export interface WorkshopSyllabusItem {
  title: string;
  duration?: string;
  topics: string[];
}

export interface WorkshopSpeakerInfo {
  name: string;
  role: string;
  organization: string;
  bio?: string;
  photo_url?: string;
  linkedin_url?: string;
}

export interface WorkshopCoordinatorInfo {
  name: string;
  phone: string;
  whatsapp?: string;
  role?: string;
}

export interface PaymentIntentAttendeeDraft {
  workshop_id: number;
  attendee_name: string;
  attendee_email: string;
  attendee_phone: string;
  college: string;
  is_self?: boolean;
}

export interface PaymentIntentDraftJson {
  workshop_ids: number[];
  attendees: PaymentIntentAttendeeDraft[];
  overlap_acknowledged: boolean;
  applied_discount_rule_id: number | null;
  subtotal_paise: number;
  discount_paise: number;
}

const workshopFormatEnum = pgEnum("workshop_format", ["HANDS_ON", "DEMO"]);

const workshopStatusEnum = pgEnum("workshop_status", [
  "DRAFT",
  "OPEN",
  "CLOSED",
]);

const discountRuleTypeEnum = pgEnum("discount_rule_type", [
  "COMBO_WORKSHOPS",
  "GROUP_SEATS",
]);

const upiChannelEnum = pgEnum("upi_channel", ["ONLINE", "ONSITE", "BOTH"]);

const orderChannelEnum = pgEnum("order_channel", ["ONLINE", "ONSITE"]);

const upiStatusEnum = pgEnum("upi_status", [
  "ACTIVE",
  "PAUSED",
  "EXHAUSTED",
  "ARCHIVED",
  "EMERGENCY_DISABLED",
]);

const paymentIntentStateEnum = pgEnum("payment_intent_state", [
  "HOLD",
  "SUBMITTED",
  "SWITCHED",
  "EXPIRED",
  "CANCELLED",
]);

const orderStatusEnum = pgEnum("order_status", [
  "PENDING",
  "APPROVED",
  "REJECTED",
]);

const orderMatchSourceEnum = pgEnum("order_match_source", [
  "MANUAL",
  "CSV_AUTO",
]);

const workshops = pgTable("workshops", {
  id: serial("id").primaryKey(),
  slug: varchar("slug", { length: 120 }).notNull().unique(),
  title: varchar("title", { length: 200 }).notNull(),
  subtitle: text("subtitle"),
  description: text("description").notNull(),
  format: workshopFormatEnum("format").notNull().default("HANDS_ON"),
  difficulty: varchar("difficulty", { length: 60 }).notNull().default("Intermediate"),
  banner_url: text("banner_url"),
  perks_json: jsonb("perks_json").$type<string[]>().notNull().default([]),
  syllabus_json: jsonb("syllabus_json")
    .$type<WorkshopSyllabusItem[]>()
    .notNull()
    .default([]),
  prerequisites_json: jsonb("prerequisites_json")
    .$type<string[]>()
    .notNull()
    .default([]),
  speaker_json: jsonb("speaker_json").$type<WorkshopSpeakerInfo | null>(),
  policies_json: jsonb("policies_json").$type<string[]>().notNull().default([]),
  coordinators_json: jsonb("coordinators_json")
    .$type<WorkshopCoordinatorInfo[]>()
    .notNull()
    .default([]),
  date: date("date").notNull(),
  start_time: time("start_time").notNull(),
  end_time: time("end_time").notNull(),
  venue: varchar("venue", { length: 200 }).notNull(),
  fee_paise: integer("fee_paise").notNull(),
  capacity: integer("capacity").notNull(),
  status: workshopStatusEnum("status").notNull().default("OPEN"),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

const discountRules = pgTable("discount_rules", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 150 }).notNull(),
  rule_type: discountRuleTypeEnum("rule_type").notNull(),
  min_qty: integer("min_qty").notNull(),
  applicable_workshop_ids: jsonb("applicable_workshop_ids")
    .$type<number[]>()
    .notNull()
    .default([]),
  discount_paise: integer("discount_paise"),
  fixed_bundle_price_paise: integer("fixed_bundle_price_paise"),
  is_active: boolean("is_active").notNull().default(true),
  created_at: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

const upiAccounts = pgTable(
  "upi_accounts",
  {
    id: serial("id").primaryKey(),
    upi_code: varchar("upi_code", { length: 32 }).notNull().unique(),
    owner_name: varchar("owner_name", { length: 150 }).notNull(),
    owner_admin_id: bigint("owner_admin_id", { mode: "number" }),
    upi_id: varchar("upi_id", { length: 150 }).notNull(),
    qr_image_url: text("qr_image_url").notNull(),
    channel: upiChannelEnum("channel").notNull().default("ONLINE"),
    daily_txn_cap: integer("daily_txn_cap").notNull().default(15),
    daily_amount_cap_paise: integer("daily_amount_cap_paise")
      .notNull()
      .default(4000000),
    status: upiStatusEnum("status").notNull().default("ACTIVE"),
    created_at: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    ownerAdminFk: foreignKey({
      columns: [table.owner_admin_id],
      foreignColumns: [admins.admin_id],
      name: "upi_accounts_owner_admin_id_fkey",
    }).onDelete("set null"),
    statusIdx: index("idx_upi_accounts_status").on(table.status),
    ownerAdminIdx: index("idx_upi_accounts_owner_admin_id").on(table.owner_admin_id),
  }),
);

const paymentIntents = pgTable(
  "payment_intents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    user_id: bigint("user_id", { mode: "number" }).notNull(),
    assigned_upi_code: varchar("assigned_upi_code", { length: 32 }),
    order_draft_json: jsonb("order_draft_json")
      .$type<PaymentIntentDraftJson>()
      .notNull(),
    expected_amount_paise: integer("expected_amount_paise").notNull(),
    channel: orderChannelEnum("channel").notNull().default("ONLINE"),
    excluded_upi_codes: jsonb("excluded_upi_codes")
      .$type<string[]>()
      .notNull()
      .default([]),
    expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
    state: paymentIntentStateEnum("state").notNull().default("HOLD"),
    created_at: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    userFk: foreignKey({
      columns: [table.user_id],
      foreignColumns: [users.user_id],
      name: "payment_intents_user_id_fkey",
    }).onDelete("restrict"),
    upiFk: foreignKey({
      columns: [table.assigned_upi_code],
      foreignColumns: [upiAccounts.upi_code],
      name: "payment_intents_assigned_upi_code_fkey",
    }).onDelete("set null"),
    userStateIdx: index("idx_payment_intents_user_state").on(
      table.user_id,
      table.state,
    ),
    stateExpiresIdx: index("idx_payment_intents_state_expires").on(
      table.state,
      table.expires_at,
    ),
    oneHoldPerUserIdx: uniqueIndex("idx_payment_intents_one_hold_per_user")
      .on(table.user_id)
      .where(sql`${table.state} = 'HOLD'`),
    upiStateExpiresIdx: index("idx_payment_intents_upi_state_expires").on(
      table.assigned_upi_code,
      table.state,
      table.expires_at,
    ),
  }),
);

const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    pass_code: varchar("pass_code", { length: 32 }).notNull().unique(),
    user_id: bigint("user_id", { mode: "number" }).notNull(),
    intent_id: uuid("intent_id").notNull(),
    idempotency_key: uuid("idempotency_key").notNull().unique(),
    buyer_name: varchar("buyer_name", { length: 150 }).notNull(),
    buyer_email: varchar("buyer_email", { length: 255 }).notNull(),
    buyer_phone: varchar("buyer_phone", { length: 20 }).notNull(),
    sender_upi_id: varchar("sender_upi_id", { length: 150 }).notNull(),
    assigned_upi_code: varchar("assigned_upi_code", { length: 32 }).notNull(),
    utr_number: varchar("utr_number", { length: 12 }).notNull(),
    receipt_url: text("receipt_url"),
    amount_paise: integer("amount_paise").notNull(),
    discount_rule_id: integer("discount_rule_id"),
    overlap_acknowledged: boolean("overlap_acknowledged")
      .notNull()
      .default(false),
    over_capacity_flag: boolean("over_capacity_flag").notNull().default(false),
    channel: orderChannelEnum("channel").notNull().default("ONLINE"),
    status: orderStatusEnum("status").notNull().default("PENDING"),
    match_source: orderMatchSourceEnum("match_source"),
    rejection_reason: text("rejection_reason"),
    reviewed_by: bigint("reviewed_by", { mode: "number" }),
    reviewed_at: timestamp("reviewed_at", { withTimezone: true }),
    created_at: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => ({
    userFk: foreignKey({
      columns: [table.user_id],
      foreignColumns: [users.user_id],
      name: "orders_user_id_fkey",
    }).onDelete("restrict"),
    intentFk: foreignKey({
      columns: [table.intent_id],
      foreignColumns: [paymentIntents.id],
      name: "orders_intent_id_fkey",
    }).onDelete("restrict"),
    upiFk: foreignKey({
      columns: [table.assigned_upi_code],
      foreignColumns: [upiAccounts.upi_code],
      name: "orders_assigned_upi_code_fkey",
    }).onDelete("restrict"),
    discountRuleFk: foreignKey({
      columns: [table.discount_rule_id],
      foreignColumns: [discountRules.id],
      name: "orders_discount_rule_id_fkey",
    }).onDelete("set null"),
    reviewedByFk: foreignKey({
      columns: [table.reviewed_by],
      foreignColumns: [admins.admin_id],
      name: "orders_reviewed_by_fkey",
    }).onDelete("set null"),
    activeUtrUniqueIdx: uniqueIndex("idx_orders_active_utr")
      .on(table.utr_number)
      .where(sql`${table.status} != 'REJECTED'`),
    intentUniqueIdx: uniqueIndex("idx_orders_intent_id").on(table.intent_id),
    upiStatusCreatedIdx: index("idx_orders_upi_status_created").on(
      table.assigned_upi_code,
      table.status,
      table.created_at,
    ),
    statusCreatedIdx: index("idx_orders_status_created").on(
      table.status,
      table.created_at,
    ),
    userStatusIdx: index("idx_orders_user_status").on(
      table.user_id,
      table.status,
    ),
  }),
);

const orderAttendees = pgTable(
  "order_attendees",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    order_id: uuid("order_id").notNull(),
    workshop_id: integer("workshop_id").notNull(),
    attendee_name: varchar("attendee_name", { length: 150 }).notNull(),
    attendee_email: varchar("attendee_email", { length: 255 }).notNull(),
    attendee_phone: varchar("attendee_phone", { length: 20 }).notNull(),
    college: varchar("college", { length: 150 }).notNull(),
    checked_in_at: timestamp("checked_in_at", { withTimezone: true }),
  },
  (table) => ({
    orderFk: foreignKey({
      columns: [table.order_id],
      foreignColumns: [orders.id],
      name: "order_attendees_order_id_fkey",
    }).onDelete("cascade"),
    workshopFk: foreignKey({
      columns: [table.workshop_id],
      foreignColumns: [workshops.id],
      name: "order_attendees_workshop_id_fkey",
    }).onDelete("restrict"),
    orderIdx: index("idx_order_attendees_order_id").on(table.order_id),
    workshopIdx: index("idx_order_attendees_workshop_id").on(table.workshop_id),
    phoneIdx: index("idx_order_attendees_phone").on(table.attendee_phone),
    emailIdx: index("idx_order_attendees_email").on(table.attendee_email),
  }),
);

export {
  users,
  admins,
  events,
  round,
  adminAccess,
  eventParticipation,
  participationGarbage,
  winners,
  winnersGarbage,
  teamsMarks,
  r2Participation,
  r2Garbage,
  workshopFormatEnum,
  workshopStatusEnum,
  discountRuleTypeEnum,
  upiChannelEnum,
  orderChannelEnum,
  upiStatusEnum,
  paymentIntentStateEnum,
  orderStatusEnum,
  orderMatchSourceEnum,
  workshops,
  discountRules,
  upiAccounts,
  paymentIntents,
  orders,
  orderAttendees,
};
