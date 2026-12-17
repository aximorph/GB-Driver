CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY NOT NULL,
 auth_issuer TEXT NOT NULL,
 auth_subject TEXT NOT NULL,
 daily_goal_satang INTEGER CHECK (daily_goal_satang >= 0),
 settings_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings_json)),
 ai_enabled_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE (auth_issuer, auth_subject)
) STRICT;
CREATE TABLE IF NOT EXISTS shifts (
 id TEXT PRIMARY KEY NOT NULL,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 business_date TEXT NOT NULL CHECK (length(business_date)=10),
 started_at TEXT NOT NULL,
 ended_at TEXT,
 paused_at TEXT,
 total_paused_ms INTEGER NOT NULL DEFAULT 0 CHECK (total_paused_ms>=0),
 rules_snapshot_json TEXT CHECK (rules_snapshot_json IS NULL OR json_valid(rules_snapshot_json)),
 actual_grab_payout_satang INTEGER CHECK (actual_grab_payout_satang>=0),
 actual_bolt_payout_satang INTEGER CHECK (actual_bolt_payout_satang>=0),
 legacy_shift_id TEXT,
 UNIQUE (user_id,legacy_shift_id)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS shifts_one_open_per_user ON shifts(user_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS shifts_user_business_date ON shifts(user_id,business_date);
CREATE TABLE IF NOT EXISTS entries (
 id TEXT PRIMARY KEY NOT NULL,
 shift_id TEXT NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
 kind TEXT NOT NULL CHECK (kind IN ('income','expense')),
 platform TEXT CHECK (platform IN ('grab','bolt','vip','etc')),
 order_type TEXT CHECK (order_type IN ('ride','express')),
 payment_type TEXT CHECK (payment_type IN ('cash','transfer','credit')),
 expense_category TEXT,
 occurred_at TEXT,
 recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 app_fare_satang INTEGER CHECK (app_fare_satang>=0),
 customer_paid_satang INTEGER CHECK (customer_paid_satang>=0),
 driver_received_satang INTEGER CHECK (driver_received_satang>=0),
 tip_satang INTEGER CHECK (tip_satang>=0),
 expense_satang INTEGER CHECK (expense_satang>=0),
 fuel_unit_price_satang INTEGER CHECK (fuel_unit_price_satang>=0),
 fuel_millilitres INTEGER CHECK (fuel_millilitres>=0),
 trip_duration_seconds INTEGER CHECK (trip_duration_seconds>=0),
 note TEXT,
 source TEXT NOT NULL DEFAULT 'web' CHECK (source IN ('web','ai','import')),
 legacy_entry_id TEXT,
 idempotency_key TEXT,
 CHECK (trip_duration_seconds IS NULL OR (kind='income' AND source<>'ai')),
 CHECK ((kind='income' AND platform IS NOT NULL AND driver_received_satang IS NOT NULL AND expense_satang IS NULL)
    OR (kind='expense' AND expense_satang IS NOT NULL AND platform IS NULL AND driver_received_satang IS NULL)),
 UNIQUE (shift_id,legacy_entry_id),
 UNIQUE (shift_id,idempotency_key)
) STRICT;
CREATE INDEX IF NOT EXISTS entries_shift_recorded ON entries(shift_id,recorded_at);
