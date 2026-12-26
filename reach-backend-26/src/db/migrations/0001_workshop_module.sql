-- REACH'27 Workshop Module Migration
-- Apply after base schema (users, admins) exists.

DO $$ BEGIN
  CREATE TYPE workshop_format AS ENUM ('HANDS_ON', 'DEMO');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE workshop_status AS ENUM ('DRAFT', 'OPEN', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE discount_rule_type AS ENUM ('COMBO_WORKSHOPS', 'GROUP_SEATS');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE upi_channel AS ENUM ('ONLINE', 'ONSITE', 'BOTH');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE order_channel AS ENUM ('ONLINE', 'ONSITE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE upi_status AS ENUM ('ACTIVE', 'PAUSED', 'EXHAUSTED', 'ARCHIVED', 'EMERGENCY_DISABLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE payment_intent_state AS ENUM ('HOLD', 'SUBMITTED', 'SWITCHED', 'EXPIRED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE order_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE order_match_source AS ENUM ('MANUAL', 'CSV_AUTO');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS workshops (
  id serial PRIMARY KEY,
  slug varchar(120) NOT NULL UNIQUE,
  title varchar(200) NOT NULL,
  subtitle text,
  description text NOT NULL,
  format workshop_format NOT NULL DEFAULT 'HANDS_ON',
  difficulty varchar(60) NOT NULL DEFAULT 'Intermediate',
  banner_url text,
  perks_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  syllabus_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  prerequisites_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  speaker_json jsonb,
  policies_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  coordinators_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  date date NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  venue varchar(200) NOT NULL,
  fee_paise integer NOT NULL CHECK (fee_paise >= 0),
  capacity integer NOT NULL CHECK (capacity >= 0),
  status workshop_status NOT NULL DEFAULT 'OPEN',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS discount_rules (
  id serial PRIMARY KEY,
  name varchar(150) NOT NULL,
  rule_type discount_rule_type NOT NULL,
  min_qty integer NOT NULL CHECK (min_qty >= 2),
  applicable_workshop_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  discount_paise integer CHECK (discount_paise IS NULL OR discount_paise >= 0),
  fixed_bundle_price_paise integer CHECK (fixed_bundle_price_paise IS NULL OR fixed_bundle_price_paise >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS upi_accounts (
  id serial PRIMARY KEY,
  upi_code varchar(32) NOT NULL UNIQUE,
  owner_name varchar(150) NOT NULL,
  owner_admin_id bigint REFERENCES admins(admin_id) ON DELETE SET NULL,
  upi_id varchar(150) NOT NULL,
  qr_image_url text NOT NULL,
  channel upi_channel NOT NULL DEFAULT 'ONLINE',
  daily_txn_cap integer NOT NULL DEFAULT 15 CHECK (daily_txn_cap > 0),
  daily_amount_cap_paise integer NOT NULL DEFAULT 4000000 CHECK (daily_amount_cap_paise > 0),
  status upi_status NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_upi_accounts_status ON upi_accounts (status);
CREATE INDEX IF NOT EXISTS idx_upi_accounts_owner_admin_id ON upi_accounts (owner_admin_id);

CREATE TABLE IF NOT EXISTS payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id bigint NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  assigned_upi_code varchar(32) REFERENCES upi_accounts(upi_code) ON DELETE SET NULL,
  order_draft_json jsonb NOT NULL,
  expected_amount_paise integer NOT NULL CHECK (expected_amount_paise >= 0),
  channel order_channel NOT NULL DEFAULT 'ONLINE',
  excluded_upi_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
  expires_at timestamptz NOT NULL,
  state payment_intent_state NOT NULL DEFAULT 'HOLD',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_intents_user_state
  ON payment_intents (user_id, state);

CREATE INDEX IF NOT EXISTS idx_payment_intents_state_expires
  ON payment_intents (state, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_intents_one_hold_per_user
  ON payment_intents (user_id)
  WHERE state = 'HOLD';

CREATE INDEX IF NOT EXISTS idx_payment_intents_upi_state_expires
  ON payment_intents (assigned_upi_code, state, expires_at);

CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_code varchar(32) NOT NULL UNIQUE,
  user_id bigint NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
  intent_id uuid NOT NULL REFERENCES payment_intents(id) ON DELETE RESTRICT,
  idempotency_key uuid NOT NULL UNIQUE,
  buyer_name varchar(150) NOT NULL,
  buyer_email varchar(255) NOT NULL,
  buyer_phone varchar(20) NOT NULL,
  sender_upi_id varchar(150) NOT NULL,
  assigned_upi_code varchar(32) NOT NULL REFERENCES upi_accounts(upi_code) ON DELETE RESTRICT,
  utr_number varchar(12) NOT NULL CHECK (utr_number ~ '^\d{12}$'),
  receipt_url text,
  amount_paise integer NOT NULL CHECK (amount_paise >= 0),
  discount_rule_id integer REFERENCES discount_rules(id) ON DELETE SET NULL,
  overlap_acknowledged boolean NOT NULL DEFAULT false,
  over_capacity_flag boolean NOT NULL DEFAULT false,
  channel order_channel NOT NULL DEFAULT 'ONLINE',
  status order_status NOT NULL DEFAULT 'PENDING',
  match_source order_match_source,
  rejection_reason text,
  reviewed_by bigint REFERENCES admins(admin_id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_active_utr
  ON orders (utr_number)
  WHERE status != 'REJECTED';

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_intent_id
  ON orders (intent_id);

CREATE INDEX IF NOT EXISTS idx_orders_upi_status_created
  ON orders (assigned_upi_code, status, created_at);

CREATE INDEX IF NOT EXISTS idx_orders_status_created
  ON orders (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_user_status
  ON orders (user_id, status);

CREATE TABLE IF NOT EXISTS order_attendees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  workshop_id integer NOT NULL REFERENCES workshops(id) ON DELETE RESTRICT,
  attendee_name varchar(150) NOT NULL,
  attendee_email varchar(255) NOT NULL,
  attendee_phone varchar(20) NOT NULL,
  college varchar(150) NOT NULL,
  checked_in_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_order_attendees_order_id
  ON order_attendees (order_id);

CREATE INDEX IF NOT EXISTS idx_order_attendees_workshop_id
  ON order_attendees (workshop_id);

CREATE INDEX IF NOT EXISTS idx_order_attendees_phone
  ON order_attendees (attendee_phone);

CREATE INDEX IF NOT EXISTS idx_order_attendees_email
  ON order_attendees (attendee_email);
