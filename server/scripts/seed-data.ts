/**
 * Made-up data for development and tests. Every name, email and patient ID is invented.
 * The same `today` always gives the same data, so tests can rely on it.
 */

export type Row = Record<string, unknown>
export type SeedData = { table: string; rows: Row[] }[]

export const SEED_PASSWORD = 'matrix-local-only'

/** Readable, stable IDs, e.g. id('clinic', 1). */
const KINDS = ['clinic', 'user', 'provider', 'patient', 'sheet', 'row', 'pay', 'todo'] as const
export function id(kind: (typeof KINDS)[number], n: number): string {
  const k = String(KINDS.indexOf(kind) + 1).padStart(4, '0')
  return `00000000-${k}-4000-8000-${String(n).padStart(12, '0')}`
}

/** One account per role, plus a second clinic's staff for access tests. */
export const seedUsers = [
  { n: 1, role: 'super_admin', email: 'super@matrix.test', name: 'Sam Super', clinics: [] },
  { n: 2, role: 'admin', email: 'admin@matrix.test', name: 'Ada Admin', clinics: [1, 2, 3] },
  { n: 3, role: 'view_only_admin', email: 'viewadmin@matrix.test', name: 'Vic Viewer', clinics: [1, 2, 3] },
  { n: 4, role: 'billing_staff', email: 'billing@matrix.test', name: 'Bea Billing', clinics: [1, 2] },
  { n: 5, role: 'view_only_billing', email: 'viewbilling@matrix.test', name: 'Val Viewer', clinics: [1] },
  { n: 6, role: 'provider', email: 'provider@matrix.test', name: 'Pat Provider', clinics: [1] },
  { n: 7, role: 'office_staff', email: 'office@matrix.test', name: 'Ollie Office', clinics: [1] },
  { n: 8, role: 'official_staff', email: 'official@matrix.test', name: 'Oz Official', clinics: [1] },
  { n: 9, role: 'office_staff', email: 'office2@matrix.test', name: 'Nel North', clinics: [2] },
  { n: 10, role: 'provider', email: 'provider2@matrix.test', name: 'Quinn Second', clinics: [2] },
  { n: 11, role: 'billing_staff', email: 'inactive@matrix.test', name: 'Ian Inactive', clinics: [1], active: false },
]

const seedClinics = [
  { n: 1, name: 'Test Clinic Alpha', payroll: 1, invoice_rate: 0.05, invoice_per_provider: false },
  { n: 2, name: 'Test Clinic Beta', payroll: 2, invoice_rate: 0.06, invoice_per_provider: false },
  { n: 3, name: 'Test Clinic Gamma', payroll: 1, invoice_rate: 0.05, invoice_per_provider: true },
]

/** `rows` is how many visits this month's sheet holds. Provider 2 has the large sheet for speed tests. */
const seedProviders = [
  { n: 1, first: 'Pat', last: 'Provider', email: 'provider@matrix.test', clinic: 1, rows: 40 },
  { n: 2, first: 'Lee', last: 'Large', email: 'large@matrix.test', clinic: 1, rows: 250 },
  { n: 3, first: 'Quinn', last: 'Second', email: 'provider2@matrix.test', clinic: 2, rows: 40 },
  { n: 4, first: 'Gil', last: 'Gamma', email: 'gamma1@matrix.test', clinic: 3, rows: 25 },
  { n: 5, first: 'Gwen', last: 'Gamma', email: 'gamma2@matrix.test', clinic: 3, rows: 25, invoice_rate: 0.07 },
]

const PATIENTS_PER_CLINIC = 40
const FIRST = ['Alex', 'Blair', 'Casey', 'Drew', 'Emery', 'Finley', 'Gray', 'Harper', 'Indigo', 'Jules']
const INSURANCE = ['Test Health Plan', 'Sample Mutual', 'Example Care', 'Demo Insurance']
const CPT = ['99213', '99214', '90834', '90837', '90833', '99204']
const APPOINTMENT = ['Complete', 'Complete', 'Complete', 'PP Complete', 'No Show', 'Rescheduled', 'Cancellation']
const CLAIM = ['Claim Sent', 'Paid', 'Paid', 'Pending Pay', 'Deductible', 'Denial']

/** Small seeded random generator (mulberry32). */
function randomFrom(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ymd = (year: number, month: number, day: number) =>
  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

export function buildSeedData(passwordHash: string, today = new Date()): SeedData {
  const random = randomFrom(20261221)
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
  const money = (min: number, max: number) => (min + random() * (max - min)).toFixed(2)

  const thisMonth = { year: today.getFullYear(), month: today.getMonth() + 1 }
  const lastMonth =
    thisMonth.month === 1 ? { year: thisMonth.year - 1, month: 12 } : { ...thisMonth, month: thisMonth.month - 1 }

  const clinics = seedClinics.map(({ n, ...c }) => ({
    id: id('clinic', n), ...c, phone: `555-010${n}`, fax: `555-020${n}`, npi: `000000000${n}`, ein: `00-000000${n}`,
  }))
  const clinicAddresses = seedClinics.map(({ n }) => ({
    clinic_id: id('clinic', n), line_index: 1, address: `${n}00 Example Street, Testville, CA 90000`,
  }))
  // Before users: a database trigger adds a provider for a provider login that has none.
  const providers = seedProviders.map((p) => ({
    id: id('provider', p.n), first_name: p.first, last_name: p.last, email: p.email, specialty: 'Testing',
    clinic_ids: [id('clinic', p.clinic)], invoice_rate: p.invoice_rate ?? null, show_visit_type_column: p.n === 1,
  }))
  const users = seedUsers.map((u) => ({
    id: id('user', u.n), email: u.email, full_name: u.name, role: u.role, active: u.active ?? true,
    clinic_ids: u.clinics.map((c) => id('clinic', c)), password: passwordHash, highlight_color: '#eab308',
    hourly_pay: u.role === 'billing_staff' ? 25 : null,
  }))

  const patients = seedClinics.flatMap((c) =>
    Array.from({ length: PATIENTS_PER_CLINIC }, (_, i) => ({
      id: id('patient', c.n * 1000 + i), clinic_id: id('clinic', c.n), patient_id: `T${c.n * 1000 + i}`,
      first_name: FIRST[i % FIRST.length], last_name: String.fromCharCode(65 + (i % 26)),
      insurance: INSURANCE[i % INSURANCE.length], copay: String((i % 4) * 10), coinsurance: String((i % 3) * 10),
    })),
  )

  const sheets: Row[] = []
  const sheetRows: Row[] = []
  const pay: Row[] = []
  const payRows: Row[] = []
  for (const p of seedProviders) {
    const payrolls = seedClinics.find((c) => c.n === p.clinic)!.payroll === 2 ? [1, 2] : [1]
    for (const [periodIndex, period] of [lastMonth, thisMonth].entries()) {
      for (const payroll of payrolls) {
        const sheetId = id('sheet', sheets.length + 1)
        sheets.push({ id: sheetId, clinic_id: id('clinic', p.clinic), provider_id: id('provider', p.n), ...period, payroll })

        const count = periodIndex === 0 ? 20 : p.rows
        for (let i = 0; i < count; i++) {
          // Rows 0 and 1 are two real visits by one patient on one day. The old app merged these.
          const sameVisitDay = i < 2
          const day = sameVisitDay ? 5 : 1 + (i % 28)
          const patient = p.clinic * 1000 + (sameVisitDay ? 0 : i % PATIENTS_PER_CLINIC)
          const claim = pick(CLAIM)
          const paid = claim === 'Paid'
          const insurance = paid ? money(60, 180) : null
          const collected = random() < 0.5 ? money(10, 40) : null
          sheetRows.push({
            id: id('row', sheetRows.length + 1), sheet_id: sheetId, sort_order: i, patient_id: `T${patient}`,
            appointment_date: ymd(period.year, period.month, day), visit_type: pick(['In-person', 'Telehealth']),
            cpt_code: sameVisitDay ? ['99213', '90833'][i] : pick(CPT), appointment_status: pick(APPOINTMENT),
            claim_status: claim, submit_date: ymd(period.year, period.month, Math.min(day + 1, 28)),
            insurance_payment: insurance, collected_from_patient: collected,
            patient_pay_status: collected ? 'Paid' : null,
            payment_date: paid ? ymd(period.year, period.month, Math.min(day + 2, 28)) : null,
            total: insurance || collected ? (Number(insurance ?? 0) + Number(collected ?? 0)).toFixed(2) : null,
            notes: i % 10 === 0 ? 'Test note' : null,
          })
        }

        // Last month is paid out; this month has no Provider Pay yet, as in real use.
        if (periodIndex === 0) {
          const payId = id('pay', pay.length + 1)
          const [patientTotal, insuranceTotal, arTotal] = [money(200, 400), money(900, 1800), money(0, 200)]
          const total = Number(patientTotal) + Number(insuranceTotal) + Number(arTotal)
          pay.push({
            id: payId, clinic_id: id('clinic', p.clinic), provider_id: id('provider', p.n), ...period, payroll,
            pay_date: ymd(thisMonth.year, thisMonth.month, 5), pay_period: `${period.month}/${period.year}`,
          })
          const lines = [
            ['Description', 'Amount', 'Notes'],
            ['Patient Payments', patientTotal, ''],
            ['Insurance Payments', insuranceTotal, ''],
            ['A/R Payments', arTotal, ''],
            ['', '', ''],
            ['Total Payments', total.toFixed(2), ''],
            ['Provider Cut', (total * 0.7).toFixed(2), ''],
            ['── Paystub Additional Pay ──', '', ''],
          ]
          payRows.push(
            ...lines.map(([description, amount, notes], row_index) => ({
              provider_pay_id: payId, row_index, description, amount, notes,
            })),
          )
        }
      }
    }
  }

  const receivables = seedProviders.flatMap((p) =>
    Array.from({ length: 4 }, (_, i) => ({
      clinic_id: id('clinic', p.clinic), provider_id: id('provider', p.n), ar_id: `T${p.clinic * 1000 + i}`,
      name: `${FIRST[i]} ${String.fromCharCode(65 + i)}`, date_of_service: ymd(lastMonth.year, lastMonth.month, 3 + i),
      date_recorded: ymd(thisMonth.year, thisMonth.month, 2), amount: money(20, 90),
      type: pick(['Patient', 'Insurance', 'Admin']), ar_year: thisMonth.year, ar_month: thisMonth.month, payroll: 1,
    })),
  )
  const todos = seedClinics.flatMap((c) =>
    ['Open', 'Open', 'Complete'].map((status, i) => ({
      id: id('todo', c.n * 10 + i), clinic_id: id('clinic', c.n), display_id: `TD-${c.n}${i}`,
      issue: `Test issue ${i + 1}`, status, notes: 'Made-up item', created_by: id('user', 4),
    })),
  )
  const schedules = [1, 3].flatMap((n) => {
    const clinic = seedProviders.find((p) => p.n === n)!.clinic
    return Array.from({ length: 5 }, (_, i) => ({
      clinic_id: id('clinic', clinic), provider_id: id('provider', n), patient_id: `T${clinic * 1000 + i}`,
      patient_name: `${FIRST[i]} ${String.fromCharCode(65 + i)}`, insurance: INSURANCE[i % INSURANCE.length],
      date_of_service: ymd(thisMonth.year, thisMonth.month, 10 + i),
    }))
  })
  const monthStart = ymd(thisMonth.year, thisMonth.month, 1)
  const timecards = [
    {
      user_id: id('user', 4), clinic_id: id('clinic', 1), clock_in: `${monthStart}T17:00:00Z`,
      clock_out: `${monthStart}T21:00:00Z`, hours: 4, hourly_pay: 25, amount_paid: 100, week_start_date: monthStart,
    },
  ]

  return [
    { table: 'clinics', rows: clinics },
    { table: 'clinic_addresses', rows: clinicAddresses },
    { table: 'providers', rows: providers },
    { table: 'users', rows: users },
    { table: 'patients', rows: patients },
    { table: 'provider_sheets', rows: sheets },
    { table: 'provider_sheet_rows', rows: sheetRows },
    { table: 'provider_pay', rows: pay },
    { table: 'provider_pay_rows', rows: payRows },
    { table: 'accounts_receivables', rows: receivables },
    { table: 'todo_lists', rows: todos },
    { table: 'provider_schedules', rows: schedules },
    { table: 'timecards', rows: timecards },
  ]
}
