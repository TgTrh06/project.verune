import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const apiRequire = createRequire(resolve(repoRoot, 'apps/api/package.json'));
const { Client } = apiRequire('pg');

const BASE_PG_URL =
  process.env.PG_ADMIN_URL || 'postgresql://verune:verune_stack_password@127.0.0.1:5434/verune';
const TEMP_DB = process.env.TEMP_MIG_DB || 'verune_mig_test';
const EVIDENCE_PATH = resolve(
  repoRoot,
  'docs/qa/evidence/full-suite/contracts/migration-idempotency.json',
);

if (!/^verune_mig_test(?:_[a-z0-9_]+)?$/.test(TEMP_DB)) {
  throw new Error(`Refusing to operate on non-disposable DB name: ${TEMP_DB}`);
}

const EXPECTED_TABLES = [
  'audit_events',
  'expense_comments',
  'expense_invoices',
  'expenses',
  'extraction_jobs',
  'mst_watchlist',
  'notifications',
  'organization_counters',
  'organizations',
  'password_reset_codes',
  'sessions',
  'user_preferences',
  'users',
  'vendors',
].sort();

const EXPECTED_INDEXES = [
  'audit_events_org_seq_uidx',
  'expense_comments_expense_idx',
  'expense_invoices_expense_idx',
  'expense_invoices_expense_version_uidx',
  'expense_invoices_org_sha256_idx',
  'expenses_org_code_uidx',
  'expenses_org_status_due_idx',
  'expenses_org_status_idx',
  'expenses_org_vendor_idx',
  'extraction_jobs_claim_idx',
  'extraction_jobs_invoice_idx',
  'extraction_jobs_status_idx',
  'mst_watchlist_org_tax_code_uidx',
  'notifications_recipient_idx',
  'notifications_recipient_unread_idx',
  'password_reset_codes_expires_idx',
  'password_reset_codes_user_created_idx',
  'sessions_expires_at_idx',
  'users_email_unique',
  'users_org_idx',
  'vendors_org_tax_code_uidx',
];

const EXPECTED_CHECK_SUBSTRINGS = {
  expenses_status_check: ['assigned', 'processing', 'matched', 'mismatch', 'proposed', 'approved', 'rejected', 'failed', 'cancelled'],
  extraction_jobs_status_check: ['queued', 'processing', 'retrying', 'completed', 'failed'],
  expense_invoices_match_status_check: ['pending', 'matched', 'mismatch'],
  mst_watchlist_risk_level_check: ['medium', 'high', 'critical'],
  notifications_type_check: [
    'EXPENSE_ASSIGNED',
    'INVOICE_UPLOADED',
    'EXTRACTION_COMPLETED',
    'EXTRACTION_FAILED',
    'EXPENSE_PROPOSED',
    'EXPENSE_DECIDED',
    'REUPLOAD_REQUESTED',
    'EXPENSE_REOPENED',
    'COMMENT_ADDED',
    'PASSWORD_RESET_REQUESTED',
  ],
  notifications_email_status_check: ['pending', 'sent', 'failed', 'skipped'],
  users_role_check: ['admin', 'accountant', 'vendor'],
};

function dbUrlFor(dbName) {
  const u = new URL(BASE_PG_URL);
  u.pathname = `/${dbName}`;
  return u.toString();
}

function runMigrate(databaseUrl) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [resolve(repoRoot, 'apps/api/scripts/migrate.cjs')], {
    env: {
      ...process.env,
      API_DATABASE_URL: databaseUrl,
      DATABASE_URL: databaseUrl,
    },
    encoding: 'utf8',
    timeout: 60000,
  });
  return {
    exitCode: res.status,
    durationMs: Date.now() - started,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
  };
}

async function snapshotSchema(client) {
  const tablesRes = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const indexesRes = await client.query(
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname`,
  );
  const constraintsRes = await client.query(
    `SELECT conname, contype, conrelid::regclass::text AS table_name,
            condeferrable, condeferred, pg_get_constraintdef(oid) AS definition
     FROM pg_constraint
     WHERE connamespace = 'public'::regnamespace
     ORDER BY table_name, conname`,
  );
  const columnsRes = await client.query(
    `SELECT table_name, column_name, data_type, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public'
     ORDER BY table_name, ordinal_position`,
  );
  const migrationsRes = await client.query(
    `SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`,
  );
  return {
    tables: tablesRes.rows.map(r => r.tablename),
    indexes: indexesRes.rows,
    constraints: constraintsRes.rows,
    columns: columnsRes.rows,
    drizzleMigrations: migrationsRes.rows,
  };
}

async function main() {
  const adminUrl = new URL(BASE_PG_URL);
  const targetDbUrl = dbUrlFor(TEMP_DB);
  const adminClient = new Client({ connectionString: adminUrl.toString(), connectionTimeoutMillis: 5000 });
  const report = {
    ranAtIso: new Date().toISOString(),
    host: `${adminUrl.hostname}:${adminUrl.port}`,
    tempDatabase: TEMP_DB,
    postgresVersion: null,
    runs: {},
    assertions: [],
    droppedCleanly: false,
    summary: { passed: 0, failed: 0, status: 'FAIL' },
  };

  function assertCheck(name, ok, detail) {
    report.assertions.push({ name, passed: Boolean(ok), detail });
    if (ok) report.summary.passed += 1;
    else report.summary.failed += 1;
  }

  let dbCreated = false;
  await adminClient.connect();
  try {
    const v = await adminClient.query('SELECT version() AS version');
    report.postgresVersion = v.rows[0]?.version ?? null;

    const collRes = await adminClient.query(
      `SELECT datname, datcollversion, pg_database_collation_actual_version(oid) AS actual_version
       FROM pg_database WHERE datname = 'template1'`,
    );
    const tpl1 = collRes.rows[0];
    report.template1Collation = tpl1 ?? null;
    const useTemplate0 = Boolean(tpl1 && tpl1.datcollversion && tpl1.actual_version && tpl1.datcollversion !== tpl1.actual_version);
    report.usedTemplate0 = useTemplate0;

    await adminClient.query(`DROP DATABASE IF EXISTS "${TEMP_DB}" WITH (FORCE)`);
    await adminClient.query(
      useTemplate0 ? `CREATE DATABASE "${TEMP_DB}" TEMPLATE template0` : `CREATE DATABASE "${TEMP_DB}"`,
    );
    dbCreated = true;

    // Run 1: fresh 0001 -> 0006
    const run1 = runMigrate(targetDbUrl);
    report.runs.first = run1;
    assertCheck('migration_run_1_exit_0', run1.exitCode === 0, run1);

    const migClient = new Client({ connectionString: targetDbUrl, connectionTimeoutMillis: 5000 });
    await migClient.connect();
    let snap1, snap2;
    try {
      snap1 = await snapshotSchema(migClient);
    } finally {
      await migClient.end();
    }

    // Run 2: immediate re-run for idempotency
    const run2 = runMigrate(targetDbUrl);
    report.runs.second = run2;
    assertCheck('migration_run_2_exit_0', run2.exitCode === 0, run2);

    const migClient2 = new Client({ connectionString: targetDbUrl, connectionTimeoutMillis: 5000 });
    await migClient2.connect();
    try {
      snap2 = await snapshotSchema(migClient2);
    } finally {
      await migClient2.end();
    }

    // Compare run1 vs run2 snapshots (100% idempotent)
    assertCheck(
      'idempotent_tables',
      JSON.stringify(snap1.tables) === JSON.stringify(snap2.tables),
      { run1Count: snap1.tables.length, run2Count: snap2.tables.length },
    );
    assertCheck(
      'idempotent_columns',
      JSON.stringify(snap1.columns) === JSON.stringify(snap2.columns),
      { run1Count: snap1.columns.length, run2Count: snap2.columns.length },
    );
    assertCheck(
      'idempotent_constraints',
      JSON.stringify(snap1.constraints) === JSON.stringify(snap2.constraints),
      { run1Count: snap1.constraints.length, run2Count: snap2.constraints.length },
    );
    assertCheck(
      'idempotent_indexes',
      JSON.stringify(snap1.indexes) === JSON.stringify(snap2.indexes),
      { run1Count: snap1.indexes.length, run2Count: snap2.indexes.length },
    );
    assertCheck(
      'idempotent_drizzle_journal',
      snap1.drizzleMigrations.length === 6 && snap2.drizzleMigrations.length === 6,
      { run1Count: snap1.drizzleMigrations.length, run2Count: snap2.drizzleMigrations.length },
    );

    // Exact 14 expected public tables
    const missingTables = EXPECTED_TABLES.filter(t => !snap2.tables.includes(t));
    const extraTables = snap2.tables.filter(t => !EXPECTED_TABLES.includes(t));
    assertCheck(
      'exact_14_public_tables',
      missingTables.length === 0 && extraTables.length === 0,
      { expected: EXPECTED_TABLES.length, actual: snap2.tables.length, tables: snap2.tables, missingTables, extraTables },
    );

    // Deferred FK: users.vendor_id -> vendors(id)
    const usersVendorFk = snap2.constraints.find(
      c => c.table_name === 'users' && c.conname === 'users_vendor_fk',
    );
    assertCheck(
      'deferred_fk_users_vendor_id',
      Boolean(
        usersVendorFk &&
          usersVendorFk.condeferrable === true &&
          usersVendorFk.condeferred === true &&
          /FOREIGN KEY \(vendor_id\) REFERENCES vendors\(id\) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED/i.test(
            usersVendorFk.definition,
          ),
      ),
      usersVendorFk ?? null,
    );

    // ON DELETE RESTRICT on expenses.vendor_id -> vendors(id)
    const expVendorFk = snap2.constraints.find(
      c => c.table_name === 'expenses' && c.conname === 'expenses_vendor_fk',
    );
    assertCheck(
      'fk_expenses_vendor_on_delete_restrict',
      Boolean(
        expVendorFk &&
          /FOREIGN KEY \(vendor_id\) REFERENCES vendors\(id\) ON DELETE RESTRICT/i.test(expVendorFk.definition),
      ),
      expVendorFk ?? null,
    );

    // Critical unique/composite indexes
    const indexNames = new Set(snap2.indexes.map(i => i.indexname));
    const missingIndexes = EXPECTED_INDEXES.filter(idx => !indexNames.has(idx));
    assertCheck(
      'critical_indexes_present',
      missingIndexes.length === 0,
      { expectedCount: EXPECTED_INDEXES.length, actualCount: snap2.indexes.length, missingIndexes },
    );

    // Critical 0006 column: expense_invoices.bounding_boxes jsonb NOT NULL DEFAULT '[]'
    const bboxCol = snap2.columns.find(
      c => c.table_name === 'expense_invoices' && c.column_name === 'bounding_boxes',
    );
    assertCheck(
      'col_expense_invoices_bounding_boxes',
      Boolean(bboxCol && bboxCol.data_type === 'jsonb' && bboxCol.is_nullable === 'NO'),
      bboxCol ?? null,
    );

    // Verify all CHECK constraints match expected enum values
    for (const [conname, values] of Object.entries(EXPECTED_CHECK_SUBSTRINGS)) {
      const con = snap2.constraints.find(c => c.conname === conname);
      const missingVals = con
        ? values.filter(val => !con.definition.includes(`'${val}'`))
        : values;
      assertCheck(
        `check_constraint_${conname}`,
        Boolean(con && missingVals.length === 0),
        { definition: con?.definition ?? null, missingVals },
      );
    }

    report.schemaCounts = {
      publicTables: snap2.tables.length,
      totalColumns: snap2.columns.length,
      totalConstraints: snap2.constraints.length,
      totalIndexes: snap2.indexes.length,
      drizzleMigrations: snap2.drizzleMigrations.length,
    };
  } finally {
    if (dbCreated) {
      await adminClient.query(`DROP DATABASE IF EXISTS "${TEMP_DB}" WITH (FORCE)`);
      const check = await adminClient.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [TEMP_DB]);
      report.droppedCleanly = check.rowCount === 0;
      assertCheck('temp_db_dropped_cleanly', report.droppedCleanly, { db: TEMP_DB });
    }
    await adminClient.end();
  }

  report.summary.status = report.summary.failed === 0 ? 'PASS' : 'FAIL';
  await mkdir(dirname(EVIDENCE_PATH), { recursive: true });
  await writeFile(EVIDENCE_PATH, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report.summary, null, 2));
  if (report.summary.failed > 0) process.exitCode = 1;
}

main().catch(async err => {
  const failReport = {
    ranAtIso: new Date().toISOString(),
    tempDatabase: TEMP_DB,
    summary: { status: 'BLOCKED', error: err.message },
  };
  await mkdir(dirname(EVIDENCE_PATH), { recursive: true });
  await writeFile(EVIDENCE_PATH, JSON.stringify(failReport, null, 2), 'utf8');
  console.error('Migration idempotency failed:', err.message);
  process.exitCode = 1;
});
