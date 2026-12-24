import type { Pool, PoolClient } from 'pg'
import type { SessionUser } from './sessions.js'

/**
 * Who may reach which clinic's records. Every data route asks these helpers; none decides on its own.
 * The role and clinics come from the database on every request (see Sessions.authenticate), so a
 * change by a super admin applies to the very next request.
 */

export const ROLES = [
  'super_admin',
  'admin',
  'view_only_admin',
  'billing_staff',
  'view_only_billing',
  'provider',
  'office_staff',
  'official_staff',
] as const
export type Role = (typeof ROLES)[number]

export const isRole = (value: unknown): value is Role => typeof value === 'string' && (ROLES as readonly string[]).includes(value)

type Db = Pool | PoolClient

// ---------- What each role may do ----------

const EVERYONE = ROLES
const STAFF_READERS = ['super_admin', 'admin', 'view_only_admin', 'billing_staff', 'view_only_billing', 'office_staff', 'official_staff'] as const

/**
 * Each area of Matrix and the roles that may read it or change it. Changing implies reading.
 * Taken from what the screens allow today; the view-only roles only read. Areas are used by the
 * routes that serve them: some arrive with Step 2, and the rules are fixed here first so those
 * routes cannot each decide differently. Finer rules (which sheet columns a role may type in)
 * belong to the routes themselves.
 */
export const PERMISSIONS = {
  /** Creating accounts, sign-in links, passwords, archive, delete. */
  accounts: { read: ['super_admin'], write: ['super_admin'] },
  /** The user list, editing people and assigning their clinics (admins: only in their clinics). */
  users: { read: ['super_admin', 'admin'], write: ['super_admin', 'admin'] },
  clinics: { read: EVERYONE, write: ['super_admin', 'admin'] },
  /** Deleting clinics and editing clinic addresses. */
  clinic_admin: { read: ['super_admin'], write: ['super_admin'] },
  billing_codes: { read: EVERYONE, write: ['super_admin'] },
  patients: { read: STAFF_READERS, write: ['super_admin', 'admin', 'billing_staff', 'office_staff'] },
  /** Provider billing sheets. A provider reaches only their own sheet. */
  sheets: {
    read: EVERYONE,
    write: ['super_admin', 'admin', 'billing_staff', 'office_staff', 'official_staff', 'provider'],
  },
  todo: {
    read: ['super_admin', 'admin', 'view_only_admin', 'billing_staff', 'view_only_billing', 'official_staff'],
    write: ['super_admin', 'admin', 'billing_staff', 'official_staff'],
  },
  /** Accounts receivable and provider pay. Level 2 providers read their own (checked by the route). */
  ar_and_pay: { read: ['super_admin', 'admin', 'view_only_admin', 'provider'], write: ['super_admin', 'admin'] },
  admin_tracking: { read: ['super_admin'], write: ['super_admin'] },
  /** Locking sheet columns. Unlocking is `unlock`. */
  column_locks: { read: EVERYONE, write: ['super_admin', 'admin'] },
  unlock: { read: ['super_admin'], write: ['super_admin'] },
  comments: { read: EVERYONE, write: ['super_admin', 'office_staff'] },
  /** Clocking in and out on one's own timecard: everyone but a super admin, as today. */
  own_timecard: { read: [], write: ROLES.filter((r) => r !== 'super_admin') },
  /** Other people's timecards (admins: billing and office staff in their clinics). */
  timecards: { read: ['super_admin', 'admin'], write: ['super_admin', 'admin'] },
  invoices: { read: ['super_admin'], write: ['super_admin'] },
  reports: { read: STAFF_READERS, write: [] },
  audit_logs: { read: ['super_admin', 'admin'], write: [] },
  save_audit: { read: ['super_admin'], write: ['super_admin'] },
  exports: { read: ['super_admin', 'admin'], write: [] },
  schedules: { read: ['super_admin', 'provider'], write: ['provider'] },
} as const satisfies Record<string, { read: readonly Role[]; write: readonly Role[] }>

export type Area = keyof typeof PERMISSIONS
export type Action = 'read' | 'write'

export function can(role: Role, area: Area, action: Action): boolean {
  const rule = PERMISSIONS[area]
  const writers = rule.write as readonly Role[]
  return action === 'write' ? writers.includes(role) : writers.includes(role) || (rule.read as readonly Role[]).includes(role)
}

// ---------- Which clinics a person reaches ----------

/**
 * Roles that reach every clinic. Admins reach only the clinics assigned to them, as the screens
 * have always shown; today's server let them through to every clinic by an oversight.
 */
export const ALL_CLINIC_ROLES: readonly Role[] = ['super_admin']

export type Access = {
  userId: string
  email: string
  role: Role
  /** True for roles that reach every clinic. */
  allClinics: boolean
  /** The clinics this person reaches. For a provider, the clinics of their provider record. */
  clinicIds: string[]
  /** For a provider: their own provider records. Empty for everyone else. */
  providerIds: string[]
}

/** What the signed-in person reaches, read fresh from the database. Null for an unknown role. */
export async function loadAccess(db: Db, user: SessionUser): Promise<Access | null> {
  if (!isRole(user.role)) return null
  const base = { userId: user.id, email: user.email, role: user.role }
  if (ALL_CLINIC_ROLES.includes(user.role)) return { ...base, allClinics: true, clinicIds: [], providerIds: [] }
  if (user.role === 'provider') {
    // A provider's clinics are those of their provider record, as the provider screens use.
    const { rows } = await db.query<{ id: string; clinic_ids: string[] }>(
      `SELECT id, coalesce(clinic_ids, '{}') AS clinic_ids FROM providers
       WHERE lower(trim(email)) = lower(trim($1)) AND active`,
      [user.email],
    )
    return {
      ...base,
      allClinics: false,
      clinicIds: [...new Set(rows.flatMap((r) => r.clinic_ids))],
      providerIds: rows.map((r) => r.id),
    }
  }
  return { ...base, allClinics: false, clinicIds: [...new Set(user.clinic_ids)], providerIds: [] }
}

export function reachesClinic(access: Access, clinicId: string): boolean {
  return access.allClinics || access.clinicIds.includes(clinicId)
}

/** True if the person reaches at least one of a record's clinics. A record with none: only all-clinic roles. */
export function reachesAny(access: Access, clinics: readonly string[]): boolean {
  return access.allClinics || clinics.some((c) => access.clinicIds.includes(c))
}

/**
 * A WHERE condition limiting a list to the person's clinics. `column` is a fixed column name,
 * never input; the clinic ids are passed as parameter `$<param>`.
 * Use: `const where = clinicCondition(access, 'clinic_id', 1)` → `WHERE ${where.sql}`, params `where.params`.
 */
export function clinicCondition(
  access: Access,
  column: string,
  param: number,
  { array = false }: { array?: boolean } = {},
): { sql: string; params: unknown[] } {
  if (access.allClinics) return { sql: 'TRUE', params: [] }
  return array
    ? { sql: `${column} && $${param}::uuid[]`, params: [access.clinicIds] }
    : { sql: `${column} = ANY($${param}::uuid[])`, params: [access.clinicIds] }
}

/** Where a record's clinic is found, for each table that belongs to a clinic. */
const DIRECT_CLINIC_TABLES = [
  'accounts_receivables',
  'ar_backups',
  'billing_todo_notes',
  'cell_comments',
  'cell_highlights',
  'clinic_addresses',
  'clinic_invoice_notes',
  'column_locks',
  'invoice_additional_fee_lines',
  'invoices',
  'is_lock_accounts_receivable',
  'is_lock_billing_todo',
  'is_lock_patients',
  'is_lock_providers',
  'patients',
  'patients_backups',
  'private_patient_claims',
  'provider_pay',
  'provider_pay_backups',
  'provider_schedules',
  'provider_sheets',
  'timecards',
  'todo_lists',
] as const
/** Tables whose rows belong to a parent record, and so to the parent's clinic: [parent, link column]. */
const CHILD_TABLES = {
  provider_sheet_rows: ['provider_sheets', 'sheet_id'],
  provider_sheet_backups: ['provider_sheets', 'sheet_id'],
  provider_sheet_tab_leave_backups: ['provider_sheets', 'sheet_id'],
  invoice_provider_lines: ['invoices', 'invoice_id'],
  provider_pay_rows: ['provider_pay', 'provider_pay_id'],
} as const

export type ClinicTable = (typeof DIRECT_CLINIC_TABLES)[number] | keyof typeof CHILD_TABLES | 'clinics' | 'providers'

/**
 * The clinics a record belongs to: one for most tables, several for a provider who works at more
 * than one. Null when the record does not exist. Table names here are fixed strings, never input.
 */
export async function clinicsOfRecord(db: Db, table: ClinicTable, id: string): Promise<string[] | null> {
  let sql: string
  if (table === 'clinics') sql = 'SELECT ARRAY[id] AS clinics FROM clinics WHERE id = $1'
  else if (table === 'providers') sql = `SELECT coalesce(clinic_ids, '{}') AS clinics FROM providers WHERE id = $1`
  else if (Object.hasOwn(CHILD_TABLES, table)) {
    const [parent, link] = CHILD_TABLES[table as keyof typeof CHILD_TABLES]
    sql = `SELECT ARRAY[p.clinic_id] AS clinics FROM ${table} r LEFT JOIN ${parent} p ON p.id = r.${link} WHERE r.id = $1`
  } else if ((DIRECT_CLINIC_TABLES as readonly string[]).includes(table))
    sql = `SELECT ARRAY[clinic_id] AS clinics FROM ${table} WHERE id = $1`
  else throw new Error(`Unknown clinic table: ${table}`)
  const { rows } = await db.query<{ clinics: (string | null)[] }>(sql, [id])
  if (!rows[0]) return null
  // A record with no clinic (a null clinic_id or a missing parent) belongs to no clinic: only
  // people who can reach every clinic may open it.
  return rows[0].clinics.filter((c): c is string => c !== null)
}
