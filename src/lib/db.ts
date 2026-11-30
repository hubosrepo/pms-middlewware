import "server-only";
import postgres from "postgres";
import { redisStorage } from "./redis";

/**
 * One Postgres client per process, and the schema applied by the app itself on
 * first use (append-only list below, each in its own transaction).
 */
let client: postgres.Sql | null = null;

export function sql(): postgres.Sql {
  if (!client) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set.");
    client = postgres(url, { max: 5, prepare: false, idle_timeout: 20, connect_timeout: 15 });
  }
  return client;
}

const MIGRATIONS: Array<{ id: string; statements: string[] }> = [
  {
    id: "0001_init",
    statements: [
      `create table if not exists upstream (
        id text primary key,
        name text not null,
        pms text not null,
        client_id text not null,
        secret_enc text not null,
        api_base_url text not null default '',
        token_url text not null default '',
        token_enc text not null default '',
        token_expires_at timestamptz,
        token_retry_after timestamptz,
        last_error text not null default '',
        created_at timestamptz not null default now()
      )`,
      `create table if not exists upstream_property (
        upstream_id text not null,
        property_id text not null,
        name text not null default '',
        address text not null default '',
        active boolean not null default true,
        fetched_at timestamptz not null default now(),
        primary key (upstream_id, property_id)
      )`,
      `create table if not exists api_key (
        id text primary key,
        upstream_id text not null,
        label text not null,
        client_id text not null unique,
        secret_hash text not null,
        allowed text[] not null default '{}',
        token_version integer not null default 1,
        revoked_at timestamptz,
        last_used_at timestamptz,
        created_at timestamptz not null default now()
      )`,
      `create table if not exists walk_cursor (
        key_id text not null,
        query_hash text not null,
        allowed_offset integer not null,
        upstream_offset integer not null,
        created_at timestamptz not null default now(),
        primary key (key_id, query_hash, allowed_offset)
      )`,
      `create table if not exists request_log (
        id bigserial primary key,
        key_id text not null,
        at timestamptz not null default now(),
        method text not null,
        path text not null,
        status integer not null,
        ms integer not null,
        rows_in integer,
        rows_out integer,
        upstream_calls integer not null default 0,
        error text not null default ''
      )`,
      `create index if not exists request_log_key_at on request_log (key_id, at)`,
    ],
  },
  {
    id: "0002_pynbooking",
    statements: [
      `alter table upstream_property add column if not exists parent_id text not null default ''`,
      `create table if not exists pyn_cursor (
        id bigserial primary key,
        key_id text not null,
        query_hash text not null,
        upstream_cursor text not null default '',
        skip integer not null default 0,
        created_at timestamptz not null default now()
      )`,
      `create table if not exists pyn_seen (
        key_id text not null,
        reservation_id text not null,
        seen_at timestamptz not null default now(),
        primary key (key_id, reservation_id)
      )`,
    ],
  },
];

let migrated: Promise<void> | null = null;

export function ensureMigrated(): Promise<void> {
  // Redis keeps no schema.
  if (redisStorage()) return Promise.resolve();
  if (!migrated) {
    migrated = run().catch((e) => {
      migrated = null;
      throw e;
    });
  }
  return migrated;
}

async function run(): Promise<void> {
  const db = sql();
  await db`create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())`;
  const done = new Set((await db`select id from schema_migrations`).map((r) => r.id as string));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    await db.begin(async (tx) => {
      for (const st of m.statements) await tx.unsafe(st);
      await tx`insert into schema_migrations (id) values (${m.id}) on conflict do nothing`;
    });
  }
}
