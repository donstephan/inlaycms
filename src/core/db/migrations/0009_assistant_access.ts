import type { Kysely } from 'kysely';

/** Per-assistant access levels and token cutoffs, and the assistant or key a change came through. */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('assistant_access')
    .addColumn('user_id', 'text', (c) => c.notNull())
    .addColumn('client_id', 'text', (c) => c.notNull())
    .addColumn('level', 'text', (c) => c.notNull().defaultTo('full'))
    .addColumn('tokens_before', 'integer')
    .addPrimaryKeyConstraint('assistant_access_pk', ['user_id', 'client_id'])
    .execute();
  await db.schema.alterTable('revisions').addColumn('via', 'text').execute();
  await db.schema.alterTable('publish_events').addColumn('via', 'text').execute();
}
