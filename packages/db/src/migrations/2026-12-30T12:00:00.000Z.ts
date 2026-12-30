import { type Kysely, sql } from "kysely";

/**
 * Purchases can be paid for without signing in, so a charge no longer has to
 * belong to a member. See ADR 064.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE charge ALTER COLUMN member_id DROP NOT NULL`.execute(
    db,
  );
}

/** Fails if any charge without a member exists; those need a home first. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE charge ALTER COLUMN member_id SET NOT NULL`.execute(db);
}
