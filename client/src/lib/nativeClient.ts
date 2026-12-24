/**
 * Browser client for the HealthBilling Node + PostgreSQL API (PostgREST-style query builder).
 */

export type ApiError = {
  message: string
  code?: string
  details?: string
  /** Seconds until another try is allowed (lockouts, code resend). */
  retryAfter?: number
  /** Wrong sign-in codes left before the sign-in must start over. */
  attemptsLeft?: number
}

/** Where a sign-in stands after each step. Sign-in is: password → emailed code → (new password) → done. */
export type SignInStep =
  | { step: 'code'; challengeId: string; emailHint: string; expiresIn: number; resendAfter: number }
  | { step: 'change_password'; challengeId: string; reason: string }
  | { step: 'done'; session: AppSession }

/** What a super admin enters to add a user. The person chooses their own password from an emailed link. */
export type NewAccount = {
  email: string
  full_name?: string | null
  role: string
  hourly_pay?: number | null
  highlight_color?: string
  /** Only for providers. */
  provider?: {
    level: 1 | 2
    provider_cut_percent: number
    invoice_rate: number | null
    npi?: string | null
    show_visit_type_column?: boolean
  }
}

/** Who an emailed link to choose a password is for. */
export type InviteInfo = { email: string; fullName: string | null; hasPassword: boolean }

type Result<T> = Promise<{ data: T | null; error: ApiError | null }>

/** A provider's settings, on a person in the user list. Pay settings come to a super admin only. */
export type ManagedProvider = {
  id: string
  npi: string | null
  active: boolean
  level?: 1 | 2
  provider_cut_percent?: number
  invoice_rate?: number | null
  show_visit_type_column?: boolean
}

/** A person as the user list shows them. Never includes a password. */
export type ManagedUser = {
  id: string
  email: string
  full_name: string | null
  role: string
  clinic_ids: string[]
  highlight_color: string | null
  hourly_pay: number | null
  active: boolean
  created_at: string
  updated_at: string
  provider: ManagedProvider | null
}

/** What a super admin may change about a person. An admin may change only `full_name` and `hourly_pay`. */
export type PersonChanges = Partial<{
  email: string
  full_name: string | null
  role: string
  hourly_pay: number | null
  highlight_color: string
}>

/** A provider's settings. An admin may change only `npi`. */
export type ProviderChanges = Partial<{
  level: 1 | 2
  provider_cut_percent: number
  invoice_rate: number | null
  npi: string | null
  show_visit_type_column: boolean
}>

export type AppUser = {
  id: string
  email?: string
  aud?: string
  role?: string
  user_metadata?: { role?: string; full_name?: string; clinic_ids?: string[] }
  app_metadata?: Record<string, unknown>
}

export type AppSession = {
  access_token: string
  refresh_token: string
  expires_at?: number
  expires_in?: number
  token_type: string
  user: AppUser
}

type Filter =
  | { op: 'eq'; column: string; value: unknown }
  | { op: 'neq'; column: string; value: unknown }
  | { op: 'in'; column: string; value: unknown[] }
  | { op: 'is'; column: string; value: null | undefined }
  | { op: 'gte'; column: string; value: unknown }
  | { op: 'lte'; column: string; value: unknown }
  | { op: 'lt'; column: string; value: unknown }
  | { op: 'not'; column: string; value: unknown; comparator?: string }
  | { op: 'overlaps'; column: string; value: unknown }
  | { op: 'contains'; column: string; value: unknown }

/** `data` is intentionally loose — rows match your Postgres `public` tables. */
export type PostgrestResponse = {
  data: any
  error: ApiError | null
  count?: number | null
}

function apiBase(): string {
  return (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? ''
}

/** Set `localStorage.setItem('HB_DEBUG_QUERIES','1')` + reload to log every `/api/db/query` call (all tables). */
function hbDebugAllDbQueries(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('HB_DEBUG_QUERIES') === '1'
  } catch {
    return false
  }
}

/** Without localStorage, we still log these tables (Providers tab + related reads). */
const HB_PROVIDERS_DEBUG_TABLES = new Set([
  'provider_sheets',
  'provider_sheet_rows',
  'cell_highlights',
  'cell_comments',
  'is_lock_providers',
  'accounts_receivables',
  /** Shown when opening Billing / Providers paths (also logged from ClinicDetail). */
  'patients',
  'providers',
])

function hbTruncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…`
}

function hbSummarizeFiltersForDebug(filters: Filter[]): string {
  if (filters.length === 0) return '(no filters)'
  return filters
    .map((f) => {
      switch (f.op) {
        case 'eq':
          return `${f.column}=${hbTruncate(JSON.stringify(f.value), 40)}`
        case 'neq':
          return `${f.column}!=${hbTruncate(JSON.stringify(f.value), 24)}`
        case 'in': {
          const arr = f.value as unknown[]
          const head = arr.slice(0, 3).map((v) => hbTruncate(String(v), 16)).join(',')
          return `${f.column} in [n=${arr.length}${arr.length ? `: ${head}${arr.length > 3 ? ',…' : ''}` : ''}]`
        }
        case 'is':
          return `${f.column} is null`
        case 'gte':
        case 'lte':
        case 'lt':
          return `${f.column} ${f.op} ${hbTruncate(JSON.stringify(f.value), 24)}`
        case 'not':
          return `${f.column} not(${f.comparator ?? '?'})`
        case 'overlaps':
        case 'contains':
          return `${f.column} ${f.op}(…)`
        default:
          return `${(f as Filter).op}:${(f as { column?: string }).column ?? '?'}`
      }
    })
    .join(' | ')
}

function hbProvidersDebugCallerStack(): string {
  const lines = new Error().stack?.split('\n') ?? []
  const out: string[] = []
  for (let i = 2; i < lines.length && out.length < 8; i++) {
    const line = lines[i]!
    if (line.includes('nativeClient.ts')) continue
    out.push(line.trim())
  }
  return out.join(' ← ')
}

function hbLogProvidersDebugDbQuery(
  seq: number,
  table: string,
  action: 'select' | 'insert' | 'update' | 'delete' | 'upsert',
  detail: Record<string, unknown>,
): void {
  console.log(`[ProvidersDebug] db/query #${seq}`, { table, action, ...detail })
  console.log(`[ProvidersDebug] db/query #${seq} caller`, hbProvidersDebugCallerStack())
}

function readPersistedSession(storageKey: string): AppSession | null {
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return null
    const parsed = JSON.parse(raw) as {
      currentSession?: AppSession
      access_token?: string
      refresh_token?: string
      expires_at?: number
      user?: AppUser
    }
    const s = parsed.currentSession ?? (parsed.access_token ? (parsed as AppSession) : null)
    if (!s?.access_token) return null
    return {
      access_token: s.access_token,
      refresh_token: s.refresh_token ?? parsed.refresh_token ?? '',
      expires_at: s.expires_at ?? parsed.expires_at,
      expires_in: s.expires_in,
      token_type: s.token_type ?? 'bearer',
      user: s.user ?? parsed.user ?? { id: '', email: '' },
    }
  } catch {
    return null
  }
}

function writePersistedSession(storageKey: string, session: AppSession | null): void {
  if (!session) {
    localStorage.removeItem(storageKey)
    return
  }
  const blob = {
    currentSession: session,
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: session.expires_at,
    expires_in: session.expires_in,
    token_type: session.token_type,
    user: session.user,
  }
  localStorage.setItem(storageKey, JSON.stringify(blob))
}

/** JWT `exp` (seconds) when persisted session omits `expires_at` (older clients). */
function accessTokenExpSecondsFromJwt(accessToken: string): number | null {
  try {
    const parts = accessToken.split('.')
    if (parts.length < 2) return null
    const b64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/')
    const padded = b64 + '=='.slice((b64.length + 3) % 4)
    const payload = JSON.parse(atob(padded)) as { exp?: number }
    return typeof payload.exp === 'number' ? payload.exp : null
  } catch {
    return null
  }
}

type AuthListener = (event: string, session: AppSession | null) => void

async function sendJson(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  path: string,
  body: unknown,
  token?: string | null,
): Promise<{ res: Response; json: any }> {
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { res, json: await res.json().catch(() => ({})) }
}

const postJson = (path: string, body: unknown, token?: string | null) => sendJson('POST', path, body, token)

/** Turns a server error reply into an ApiError, keeping lockout and retry details. */
function toApiError(res: Response, json: any, fallback: string): ApiError {
  return {
    message: typeof json?.error === 'string' ? json.error : fallback,
    code: json?.code ?? (res.status === 429 ? 'too_many_attempts' : String(res.status)),
    retryAfter: typeof json?.retry_after === 'number' ? json.retry_after : undefined,
    attemptsLeft: typeof json?.attempts_left === 'number' ? json.attempts_left : undefined,
  }
}

export class PostgrestBuilder implements Promise<PostgrestResponse> {
  readonly [Symbol.toStringTag] = 'Promise'

  private table = ''
  private action: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select'
  private selectColumns = '*'
  private selectOptions?: { count?: 'exact'; head?: boolean }
  private filters: Filter[] = []
  private orders: { column: string; ascending: boolean }[] = []
  private limitN?: number
  private insertPayload?: Record<string, unknown> | Record<string, unknown>[]
  private updatePayload?: Record<string, unknown>
  private upsertOnConflict?: string
  private flagSingle = false
  private flagMaybeSingle = false
  private flagHead = false

  constructor(
    private readonly getAccessToken: () => string | null,
    private readonly preflightSession: () => Promise<void>,
    _storageKey: string,
    table: string,
  ) {
    this.table = table
  }

  select(columns = '*', opts?: { count?: 'exact'; head?: boolean }): this {
    this.selectColumns = columns
    this.selectOptions = opts
    return this
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.action = 'insert'
    this.insertPayload = values
    return this
  }

  update(values: Record<string, unknown>): this {
    this.action = 'update'
    this.updatePayload = values
    return this
  }

  upsert(
    values: Record<string, unknown> | Record<string, unknown>[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean },
  ): this {
    this.action = 'upsert'
    this.insertPayload = Array.isArray(values) ? values : [values]
    this.upsertOnConflict = options?.onConflict
    void options?.ignoreDuplicates
    return this
  }

  delete(): this {
    this.action = 'delete'
    return this
  }

  eq(column: string, value: unknown): this {
    this.filters.push({ op: 'eq', column, value })
    return this
  }

  neq(column: string, value: unknown): this {
    this.filters.push({ op: 'neq', column, value })
    return this
  }

  in(column: string, values: unknown[]): this {
    this.filters.push({ op: 'in', column, value: values })
    return this
  }

  is(column: string, value: null): this {
    this.filters.push({ op: 'is', column, value })
    return this
  }

  gte(column: string, value: unknown): this {
    this.filters.push({ op: 'gte', column, value })
    return this
  }

  lte(column: string, value: unknown): this {
    this.filters.push({ op: 'lte', column, value })
    return this
  }

  lt(column: string, value: unknown): this {
    this.filters.push({ op: 'lt', column, value })
    return this
  }

  not(column: string, op: string, value: unknown): this {
    this.filters.push({ op: 'not', column, value, comparator: op })
    return this
  }

  overlaps(column: string, value: unknown): this {
    this.filters.push({ op: 'overlaps', column, value })
    return this
  }

  contains(column: string, value: unknown[]): this {
    this.filters.push({ op: 'contains', column, value })
    return this
  }

  order(column: string, opts?: { ascending?: boolean }): this {
    this.orders.push({ column, ascending: opts?.ascending !== false })
    return this
  }

  limit(n: number): this {
    this.limitN = n
    return this
  }

  single(): this {
    this.flagSingle = true
    this.flagMaybeSingle = false
    return this
  }

  maybeSingle(): this {
    this.flagMaybeSingle = true
    this.flagSingle = false
    return this
  }

  head(): this {
    this.flagHead = true
    return this
  }

  private mapFilters(): Filter[] {
    return this.filters
  }

  private async run(): Promise<PostgrestResponse> {
    await this.preflightSession()
    const allDbg = hbDebugAllDbQueries()
    const traceTable = allDbg
    if (traceTable && typeof window !== 'undefined') {
      const w = window as Window & { __hbProvidersDebugSeq?: number; __hbProvidersDebugHint?: boolean }
      const dbgSeq = (w.__hbProvidersDebugSeq = (w.__hbProvidersDebugSeq ?? 0) + 1)
      if (dbgSeq === 1 && !allDbg && !w.__hbProvidersDebugHint) {
        w.__hbProvidersDebugHint = true
        console.info(
          '[ProvidersDebug] Logging /api/db/query for:',
          [...HB_PROVIDERS_DEBUG_TABLES].join(', '),
          '| All tables: localStorage.setItem("HB_DEBUG_QUERIES","1"); location.reload()',
        )
      }
      const detail: Record<string, unknown> = {}
      if (this.action === 'select') {
        detail.select = this.selectColumns
        detail.filters = hbSummarizeFiltersForDebug(this.mapFilters())
        if (this.orders.length) detail.order = this.orders
        if (this.limitN != null) detail.limit = this.limitN
        detail.flags = {
          single: this.flagSingle,
          maybeSingle: this.flagMaybeSingle,
          head: this.flagHead || (this.selectOptions?.head ?? false),
        }
      } else if (this.action === 'insert') {
        const p = this.insertPayload
        detail.rowCount = Array.isArray(p) ? p.length : p ? 1 : 0
      } else if (this.action === 'update' || this.action === 'delete') {
        detail.filters = hbSummarizeFiltersForDebug(this.mapFilters())
      } else if (this.action === 'upsert') {
        const rows = Array.isArray(this.insertPayload)
          ? this.insertPayload
          : this.insertPayload
            ? [this.insertPayload as Record<string, unknown>]
            : []
        detail.rowCount = rows.length
      }
      hbLogProvidersDebugDbQuery(dbgSeq, this.table, this.action, detail)
    }

    const token = this.getAccessToken()
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`

    const base = apiBase()

    if (this.action === 'select') {
      const body = {
        table: this.table,
        action: 'select' as const,
        select: this.selectColumns,
        filters: this.mapFilters(),
        orders: this.orders,
        limit: this.limitN,
        single: this.flagSingle,
        maybeSingle: this.flagMaybeSingle,
        head: this.selectOptions?.head ?? this.flagHead,
        count: this.selectOptions?.count,
      }
      const res = await fetch(`${base}/api/db/query`, { method: 'POST', headers, body: JSON.stringify(body) })
      const json = (await res.json().catch(() => ({}))) as {
        data?: any
        count?: number | null
        error?: { message?: string }
      }
      if (res.status === 406) {
        return { data: null, error: { message: json.error?.message ?? 'Not found', code: 'PGRST116' }, count: null }
      }
      if (!res.ok) {
        return { data: null, error: { message: json.error?.message ?? res.statusText, code: String(res.status) }, count: null }
      }
      if (json.error?.message) {
        return { data: null, error: { message: json.error.message }, count: null }
      }
      return { data: json.data ?? null, error: null, count: json.count ?? null }
    }

    if (this.action === 'insert') {
      const values = this.insertPayload
      if (values == null) {
        return { data: null, error: { message: 'Missing insert payload' }, count: null }
      }
      if (Array.isArray(values)) {
        if (values.length === 0) {
          return { data: null, error: { message: 'Empty insert rows' }, count: null }
        }
        // Send all rows (e.g. provider_pay_rows); previously only values[0] was sent, so payment amounts never persisted.
        const body = {
          table: this.table,
          action: 'insert' as const,
          rows: values as Record<string, unknown>[],
          single: this.flagSingle,
          maybeSingle: this.flagMaybeSingle,
        }
        const res = await fetch(`${base}/api/db/query`, { method: 'POST', headers, body: JSON.stringify(body) })
        return parseWriteResponse(res)
      }
      const body = {
        table: this.table,
        action: 'insert' as const,
        values: values as Record<string, unknown>,
        single: this.flagSingle,
        maybeSingle: this.flagMaybeSingle,
      }
      const res = await fetch(`${base}/api/db/query`, { method: 'POST', headers, body: JSON.stringify(body) })
      return parseWriteResponse(res)
    }

    if (this.action === 'update') {
      const body = {
        table: this.table,
        action: 'update' as const,
        values: this.updatePayload ?? {},
        filters: this.mapFilters(),
        single: this.flagSingle,
        maybeSingle: this.flagMaybeSingle,
      }
      const res = await fetch(`${base}/api/db/query`, { method: 'POST', headers, body: JSON.stringify(body) })
      return parseWriteResponse(res)
    }

    if (this.action === 'delete') {
      const body = {
        table: this.table,
        action: 'delete' as const,
        filters: this.mapFilters(),
        single: this.flagSingle,
        maybeSingle: this.flagMaybeSingle,
      }
      const res = await fetch(`${base}/api/db/query`, { method: 'POST', headers, body: JSON.stringify(body) })
      return parseWriteResponse(res)
    }

    if (this.action === 'upsert') {
      const rows = Array.isArray(this.insertPayload)
        ? this.insertPayload
        : this.insertPayload
          ? [this.insertPayload as Record<string, unknown>]
          : []
      const body = {
        table: this.table,
        action: 'upsert' as const,
        rows,
        onConflict: this.upsertOnConflict,
        single: this.flagSingle,
        maybeSingle: this.flagMaybeSingle,
      }
      const res = await fetch(`${base}/api/db/query`, { method: 'POST', headers, body: JSON.stringify(body) })
      return parseWriteResponse(res)
    }

    return { data: null, error: { message: 'Unsupported operation' }, count: null }
  }

  then<TResult1 = PostgrestResponse, TResult2 = never>(
    onfulfilled?: ((value: PostgrestResponse) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.run().then(onfulfilled as never, onrejected as never)
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<PostgrestResponse | TResult> {
    return this.run().catch(onrejected ?? undefined)
  }

  finally(onfinally?: (() => void) | null): Promise<PostgrestResponse> {
    return this.run().finally(onfinally ?? undefined)
  }
}

async function parseWriteResponse(res: Response): Promise<PostgrestResponse> {
  const json = (await res.json().catch(() => ({}))) as { data?: unknown; error?: { message?: string } }
  if (!res.ok) {
    return { data: null, error: { message: json.error?.message ?? res.statusText, code: String(res.status) }, count: null }
  }
  if (json.error?.message) {
    return { data: null, error: { message: json.error.message }, count: null }
  }
  return { data: json.data ?? null, error: null, count: null }
}

class StorageBucket {
  constructor(
    private readonly bucket: string,
    private readonly getAccessToken: () => string | null,
  ) {}

  async createSignedUrl(
    path: string,
    expiresIn: number,
    _options?: { download?: boolean },
  ): Promise<{ data: { signedUrl: string } | null; error: ApiError | null }> {
    const token = this.getAccessToken()
    if (!token) return { data: null, error: { message: 'Not authenticated' } }
    const base = apiBase()
    const res = await fetch(`${base}/api/storage/sign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ bucket: this.bucket, path, expiresIn }),
    })
    const json = (await res.json().catch(() => ({}))) as {
      data?: { signedUrl?: string }
      error?: string
    }
    if (!res.ok) {
      return { data: null, error: { message: (json as { error?: string }).error ?? res.statusText } }
    }
    const url = json.data?.signedUrl
    if (!url) return { data: null, error: { message: 'No signed URL in response' } }
    return { data: { signedUrl: url }, error: null }
  }

  async download(path: string): Promise<{ data: Blob | null; error: ApiError | null }> {
    const token = this.getAccessToken()
    if (!token) return { data: null, error: { message: 'Not authenticated' } }
    const base = apiBase()
    const q = new URLSearchParams({ bucket: this.bucket, path })
    const res = await fetch(`${base}/api/storage/download-file?${q}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!res.ok) {
      return { data: null, error: { message: await res.text().catch(() => res.statusText) } }
    }
    const blob = await res.blob()
    return { data: blob, error: null }
  }
}

export class NativeClient {
  /** Single in-flight refresh so parallel /api/db/query calls do not rotate the refresh token twice (second refresh would fail and clear the session). */
  private refreshInFlight: Promise<void> | null = null

  readonly auth: {
    getSession: () => Promise<{ data: { session: AppSession | null }; error: ApiError | null }>
    /** Step 1: checks the password and emails a code. Does not sign in by itself. */
    startSignIn: (creds: { email: string; password: string }) => Promise<{ data: SignInStep | null; error: ApiError | null }>
    /** Step 2: the emailed code. Signs in, or asks for a new password first. */
    verifySignInCode: (params: {
      challengeId: string
      code: string
    }) => Promise<{ data: SignInStep | null; error: ApiError | null }>
    resendSignInCode: (
      challengeId: string,
    ) => Promise<{ data: { resendAfter: number; expiresIn: number } | null; error: ApiError | null }>
    /** Step 3, only when the password no longer meets the rules. */
    setNewPasswordAndSignIn: (params: {
      challengeId: string
      newPassword: string
    }) => Promise<{ data: SignInStep | null; error: ApiError | null }>
    /** Confirms the signed-in person's password before a sensitive action. Sends no email. */
    verifyPassword: (password: string) => Promise<{ error: ApiError | null }>
    /** The signed-in person's own profile. */
    getProfile: () => Promise<{ data: Record<string, any> | null; error: ApiError | null }>
    /** Who an emailed link is for. Does not use the link up. */
    checkInvite: (token: string) => Result<InviteInfo>
    /** Sets the password from an emailed link and signs in. The link then stops working. */
    acceptInvite: (params: { token: string; newPassword: string }) => Result<AppSession>
    /** Super admin only. */
    admin: {
      /** Adds a user and emails them a link to choose a password. */
      createUser: (account: NewAccount) => Result<{ user: AppUser; inviteSent: boolean }>
      /** Emails a new link: for someone who never chose a password, or as a password reset. */
      sendInvite: (userId: string) => Result<true>
      setPassword: (userId: string, newPassword: string) => Result<true>
      /** Archive or restore. `password` is the super admin's own, checked by the server. */
      setActive: (params: { userId: string; active: boolean; password: string }) => Result<true>
      /** Permanent delete. `password` is the super admin's own, checked by the server. */
      deleteUser: (params: { userId: string; password: string }) => Result<true>
    }
    signOut: () => Promise<{ error: ApiError | null }>
    onAuthStateChange: (cb: AuthListener) => { data: { subscription: { unsubscribe: () => void } } }
    refreshSession: () => Promise<{ data: { session: AppSession | null }; error: ApiError | null }>
    updateUser: (attrs: { password?: string; current_password?: string }) => Promise<{ error: ApiError | null }>
  }

  readonly storage = {
    from: (bucket: string) => new StorageBucket(bucket, () => this.getAccessToken()),
  }

  /** A signed-in request, refreshing the access token first if it is about to expire. */
  private async signedRequest(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown) {
    await this.refreshAccessTokenIfStale()
    return sendJson(method, path, body, this.getAccessToken())
  }

  /** The person the server sends back after a change, or the server's reason for refusing. */
  private async personResult(request: Promise<{ res: Response; json: any }>, fallback: string): Result<ManagedUser> {
    const { res, json } = await request
    return res.ok && json?.user ? { data: json.user as ManagedUser, error: null } : { data: null, error: toApiError(res, json, fallback) }
  }

  /**
   * The user list and changes to people. The server decides who may do what: a super admin manages
   * everyone, an admin the staff and providers in their own clinics.
   */
  readonly people = {
    list: async (): Result<ManagedUser[]> => {
      const { res, json } = await this.signedRequest('GET', '/api/users')
      return res.ok ? { data: (json.users ?? []) as ManagedUser[], error: null } : { data: null, error: toApiError(res, json, 'Could not load users.') }
    },
    update: (userId: string, changes: PersonChanges) =>
      this.personResult(this.signedRequest('PATCH', `/api/users/${encodeURIComponent(userId)}`, changes), 'Could not save the user.'),
    /** The clinics the person works at. An admin's choice changes only the admin's own clinics. */
    setClinics: (userId: string, clinicIds: string[]) =>
      this.personResult(
        this.signedRequest('PUT', `/api/users/${encodeURIComponent(userId)}/clinics`, { clinic_ids: clinicIds }),
        'Could not save the clinics.',
      ),
    updateProvider: (userId: string, changes: ProviderChanges) =>
      this.personResult(
        this.signedRequest('PATCH', `/api/users/${encodeURIComponent(userId)}/provider`, changes),
        "Could not save the provider's settings.",
      ),
  }

  private listeners = new Set<AuthListener>()

  /** Refresh access token when missing expiry data or within 2 minutes of JWT expiry (server uses 1h access tokens). */
  private async refreshAccessTokenIfStale(): Promise<void> {
    if (this.refreshInFlight) {
      await this.refreshInFlight
      return
    }
    const s = readPersistedSession(this.storageKey)
    if (!s?.refresh_token) return
    const nowSec = Math.floor(Date.now() / 1000)
    const expSec = s.expires_at ?? accessTokenExpSecondsFromJwt(s.access_token)
    if (expSec != null && nowSec < expSec - 120) return

    const flight = (async () => {
      await this.auth.refreshSession()
    })()
    this.refreshInFlight = flight
    try {
      await flight
    } finally {
      if (this.refreshInFlight === flight) {
        this.refreshInFlight = null
      }
    }
  }

  constructor(private readonly storageKey: string) {
    const emit = (event: string, session: AppSession | null) => {
      this.listeners.forEach((l) => {
        try {
          l(event, session)
        } catch {
          /* ignore */
        }
      })
    }
    /** Saves a finished sign-in's session and tells listeners. */
    const acceptSession = (s: AppSession): AppSession => {
      const session: AppSession = {
        access_token: s.access_token,
        refresh_token: s.refresh_token ?? '',
        expires_at: s.expires_at,
        expires_in: s.expires_in,
        token_type: s.token_type ?? 'bearer',
        user: { id: s.user?.id ?? '', email: s.user?.email, user_metadata: s.user?.user_metadata },
      }
      writePersistedSession(this.storageKey, session)
      emit('SIGNED_IN', session)
      return session
    }
    /** A signed-in request, refreshing the access token first if it is about to expire. */
    const adminPost = async (path: string, body: unknown): Promise<{ res: Response; json: any }> => {
      await this.refreshAccessTokenIfStale()
      return postJson(path, body, this.getAccessToken())
    }
    const done = ({ res, json }: { res: Response; json: any }, fallback: string) =>
      res.ok ? { data: true as const, error: null } : { data: null, error: toApiError(res, json, fallback) }
    const toSignInStep = (json: any): SignInStep => {
      if (json?.session?.access_token) return { step: 'done', session: acceptSession(json.session) }
      if (json?.step === 'change_password') {
        return { step: 'change_password', challengeId: json.challenge_id, reason: json.reason ?? '' }
      }
      return {
        step: 'code',
        challengeId: json.challenge_id,
        emailHint: json.email_hint ?? 'your email',
        expiresIn: json.expires_in ?? 600,
        resendAfter: json.resend_after ?? 60,
      }
    }
    this.auth = {
      getSession: async () => {
        const session = readPersistedSession(this.storageKey)
        return { data: { session }, error: null }
      },
      startSignIn: async ({ email, password }) => {
        const { res, json } = await postJson('/api/auth/login', { email, password })
        if (!res.ok) return { data: null, error: toApiError(res, json, 'Sign-in failed. Please try again.') }
        return { data: toSignInStep(json), error: null }
      },
      verifySignInCode: async ({ challengeId, code }) => {
        const { res, json } = await postJson('/api/auth/login/verify', { challenge_id: challengeId, code })
        if (!res.ok) return { data: null, error: toApiError(res, json, 'Could not check the code. Please try again.') }
        return { data: toSignInStep(json), error: null }
      },
      resendSignInCode: async (challengeId) => {
        const { res, json } = await postJson('/api/auth/login/resend', { challenge_id: challengeId })
        if (!res.ok) return { data: null, error: toApiError(res, json, 'Could not send a new code.') }
        return { data: { resendAfter: json.resend_after ?? 60, expiresIn: json.expires_in ?? 600 }, error: null }
      },
      setNewPasswordAndSignIn: async ({ challengeId, newPassword }) => {
        const { res, json } = await postJson('/api/auth/login/change-password', {
          challenge_id: challengeId,
          new_password: newPassword,
        })
        if (!res.ok) return { data: null, error: toApiError(res, json, 'Could not save the new password.') }
        return { data: toSignInStep(json), error: null }
      },
      verifyPassword: async (password) => {
        await this.refreshAccessTokenIfStale()
        const token = this.getAccessToken()
        if (!token) return { error: { message: 'Not signed in.' } }
        const { res, json } = await postJson('/api/auth/verify-password', { password }, token)
        return { error: res.ok ? null : toApiError(res, json, 'Incorrect password.') }
      },
      getProfile: async () => {
        await this.refreshAccessTokenIfStale()
        const token = this.getAccessToken()
        if (!token) return { data: null, error: { message: 'Not signed in.' } }
        const res = await fetch(`${apiBase()}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) return { data: null, error: toApiError(res, json, 'Could not load your profile.') }
        return { data: json, error: null }
      },
      checkInvite: async (token) => {
        const { res, json } = await postJson('/api/auth/invite/check', { token })
        if (!res.ok) return { data: null, error: toApiError(res, json, 'This link could not be checked.') }
        return { data: { email: json.email, fullName: json.full_name ?? null, hasPassword: Boolean(json.has_password) }, error: null }
      },
      acceptInvite: async ({ token, newPassword }) => {
        const { res, json } = await postJson('/api/auth/invite/accept', { token, new_password: newPassword })
        if (!res.ok || !json?.session?.access_token) {
          return { data: null, error: toApiError(res, json, 'Could not save the password.') }
        }
        return { data: acceptSession(json.session), error: null }
      },
      admin: {
        createUser: async (account) => {
          const { res, json } = await adminPost('/api/auth/admin-create-user', account)
          if (!res.ok) return { data: null, error: toApiError(res, json, 'Failed to create user.') }
          return { data: { user: json.user as AppUser, inviteSent: json.invite_sent === true }, error: null }
        },
        sendInvite: async (userId) => done(await adminPost('/api/auth/admin-send-invite', { userId }), 'Could not send the link.'),
        setPassword: async (userId, newPassword) =>
          done(await adminPost('/api/auth/admin-update-password', { userId, newPassword }), 'Failed to update password.'),
        setActive: async (params) => done(await adminPost('/api/auth/admin-set-active', params), 'Failed to update the user.'),
        deleteUser: async (params) => done(await adminPost('/api/super-admin/delete-user', params), 'Failed to delete user.'),
      },
      signOut: async () => {
        const s = readPersistedSession(this.storageKey)
        try {
          await postJson('/api/auth/logout', { refresh_token: s?.refresh_token ?? '' }, s?.access_token)
        } catch {
          /* ignore */
        }
        writePersistedSession(this.storageKey, null)
        emit('SIGNED_OUT', null)
        return { error: null }
      },
      onAuthStateChange: (cb: AuthListener) => {
        this.listeners.add(cb)
        queueMicrotask(async () => {
          const { data } = await this.auth.getSession()
          cb('INITIAL_SESSION', data.session)
        })
        return {
          data: {
            subscription: {
              unsubscribe: () => {
                this.listeners.delete(cb)
              },
            },
          },
        }
      },
      refreshSession: async () => {
        const s = readPersistedSession(this.storageKey)
        if (!s?.refresh_token) {
          return { data: { session: null }, error: { message: 'No refresh token' } }
        }
        const base = apiBase()
        const res = await fetch(`${base}/api/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: s.refresh_token }),
        })
        const json = (await res.json().catch(() => ({}))) as { session?: AppSession; error?: string }
        if (!res.ok || !json.session?.access_token) {
          writePersistedSession(this.storageKey, null)
          return { data: { session: null }, error: { message: json.error ?? 'Refresh failed' } }
        }
        const next: AppSession = {
          access_token: json.session.access_token,
          refresh_token: json.session.refresh_token ?? s.refresh_token,
          expires_at: json.session.expires_at,
          expires_in: json.session.expires_in,
          token_type: json.session.token_type ?? 'bearer',
          user: {
            id: json.session.user?.id ?? s.user.id,
            email: json.session.user?.email ?? s.user.email,
            user_metadata: json.session.user?.user_metadata ?? s.user.user_metadata,
          },
        }
        writePersistedSession(this.storageKey, next)
        emit('TOKEN_REFRESHED', next)
        return { data: { session: next }, error: null }
      },
      // Changing the password signs out every other device; this one stays signed in.
      updateUser: async (attrs) => {
        await this.refreshAccessTokenIfStale()
        const token = this.getAccessToken()
        if (!token) return { error: { message: 'Not authenticated' } }
        if (attrs.password && attrs.current_password) {
          const { res, json } = await postJson(
            '/api/auth/password',
            { current_password: attrs.current_password, new_password: attrs.password },
            token,
          )
          return { error: res.ok ? null : toApiError(res, json, 'Failed to update password.') }
        }
        return { error: { message: 'Unsupported updateUser fields' } }
      },
    }
  }

  getAccessToken(): string | null {
    return readPersistedSession(this.storageKey)?.access_token ?? null
  }

  from(table: string): PostgrestBuilder {
    return new PostgrestBuilder(
      () => this.getAccessToken(),
      () => this.refreshAccessTokenIfStale(),
      this.storageKey,
      table,
    )
  }

  /** After sign-in, records a provider_login row when the user matches a provider by email. */
  async recordProviderLogin(): Promise<void> {
    const token = this.getAccessToken()
    if (!token) return
    const base = apiBase()
    await fetch(`${base}/api/auth/record-provider-login`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {})
  }
}

export function createNativeClient(storageKey: string): NativeClient {
  return new NativeClient(storageKey)
}
