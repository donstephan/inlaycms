import type { Kysely } from 'kysely';

/** Request counts per hour and per day, by status, and the pages behind them. */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('analytics_traffic')
    .addColumn('period', 'text', (c) => c.notNull())
    .addColumn('bucket', 'text', (c) => c.notNull())
    .addColumn('status', 'integer', (c) => c.notNull())
    .addColumn('requests', 'integer', (c) => c.notNull())
    .addColumn('bytes', 'integer', (c) => c.notNull())
    .addPrimaryKeyConstraint('analytics_traffic_pk', ['period', 'bucket', 'status'])
    .execute();
  await db.schema
    .createTable('analytics_pages')
    .addColumn('period', 'text', (c) => c.notNull())
    .addColumn('bucket', 'text', (c) => c.notNull())
    .addColumn('path', 'text', (c) => c.notNull())
    .addColumn('requests', 'integer', (c) => c.notNull())
    .addPrimaryKeyConstraint('analytics_pages_pk', ['period', 'bucket', 'path'])
    .execute();
}
