import { Fragment, useState, useEffect } from 'react'
import type { ReactNode } from 'react'
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom'
import { apiClient } from '@/lib/apiClient'
import { useAuth } from '@/contexts/AuthContext'
import { User, UserRole, BillingCode, Clinic, ProviderSheet, AuditLog, Provider } from '@/types'
import {
  AlertCircle, Archive, ArchiveRestore, Building2, Check, Download, Edit, Eye, EyeOff, FileText, Key, Link2,
  Loader2, Mail, MapPin, Palette, Plus, Search, Stethoscope, Trash2, Unlock, Upload, UserCheck, Users,
} from 'lucide-react'
import { cn, formatDate, formatDateTime, readableTextColor } from '@/lib/utils'
import {
  Avatar, Button, buttonClass, Callout, checkboxClass, Field, IconButton, IconGap, inputClass, Modal, Panel,
  PanelHeader, Pill, ROLE_LABELS, RolePill, Switch, ToastProvider, useToast,
} from '@/components/ui'
import type { PillTone } from '@/components/ui'
import { fetchClinicAddressesByClinicIds } from '@/lib/clinicAddresses'
import MonthCloseTab from '@/components/MonthCloseTab'
import { MIN_PASSWORD_LENGTH, PASSWORD_RULES } from '@/lib/passwordRules'

/** Convert array of objects to CSV string (header row + data rows, values escaped). */
function toCSV(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return ''
  const escape = (val: unknown): string => {
    if (val == null) return ''
    let s: string
    if (Array.isArray(val)) s = val.join('; ')
    else if (typeof val === 'object') s = JSON.stringify(val)
    else s = String(val)
    if (/[,"\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
    return s
  }
  const keys = Object.keys(rows[0])
  const header = keys.map(escape).join(',')
  const dataLines = rows.map(row => keys.map(k => escape(row[k])).join(','))
  // Prefix UTF-8 BOM (﻿) so Excel never falls into legacy SYLK detection (any CSV whose first
  // two bytes are "ID" gets rejected with "the file is corrupted") and reads as UTF-8 for special chars.
  return '﻿' + [header, ...dataLines].join('\r\n')
}

const PATIENT_EXCLUDED_EXPORT_KEYS = new Set(['id', 'clinic_id', 'patient_id', 'created_at', 'updated_at'])

/** Build one CSV row from a full `patients` record by removing only excluded columns. */
function patientRecordToExportRow(p: Record<string, unknown>, index: number): Record<string, unknown> {
  const out: Record<string, unknown> = { 'No.': index + 1 }
  Object.keys(p).forEach((key) => {
    if (PATIENT_EXCLUDED_EXPORT_KEYS.has(key)) return
    const v = p[key]
    out[key] = v == null || v === 'null' ? '' : v
  })
  return out
}

function hasNonEmpty(v: unknown): boolean {
  if (v == null) return false
  const s = String(v).trim()
  return s !== '' && s.toLowerCase() !== 'null'
}

function isEmptyPatientExportRecord(p: Record<string, unknown>): boolean {
  return !(
    hasNonEmpty(p['first_name']) ||
    hasNonEmpty(p['last_name']) ||
    hasNonEmpty(p['phone']) ||
    hasNonEmpty(p['email']) ||
    hasNonEmpty(p['address']) ||
    hasNonEmpty(p['insurance']) ||
    hasNonEmpty(p['subscriber_id']) ||
    hasNonEmpty(p['copay']) ||
    hasNonEmpty(p['coinsurance']) ||
    hasNonEmpty(p['date_of_birth'])
  )
}

type SettingsTabId = 'users' | 'billing-codes' | 'audit-logs' | 'unlock' | 'clinics' | 'export' | 'month-close' | 'change-password'
type Variant = 'super_admin' | 'admin'
type StatusFilter = 'all' | 'active' | 'archived'
/** A yes/no question shown in a pop-up before a quick action (send a link, delete a code, unlock). */
type PendingConfirm = {
  title: string
  description?: string
  body: ReactNode
  confirmLabel: string
  danger?: boolean
  run: () => Promise<void>
}

export default function SuperAdminSettingsPage() {
  return (
    <ToastProvider>
      <SuperAdminSettings />
    </ToastProvider>
  )
}

function SuperAdminSettings() {
  const { userProfile } = useAuth()
  const toast = useToast()
  const location = useLocation()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab') || 'users'
  const [activeTab, setActiveTab] = useState<SettingsTabId>((tabParam as SettingsTabId) || 'users')

  const isSuperAdminPath = location.pathname.startsWith('/super-admin-settings')
  const isAdminPath = location.pathname.startsWith('/admin-settings')
  const variant: Variant | null =
    isSuperAdminPath && userProfile?.role === 'super_admin'
      ? 'super_admin'
      : (isAdminPath && (userProfile?.role === 'admin' || userProfile?.role === 'super_admin'))
        ? 'admin'
        : null

  useEffect(() => {
    if (!userProfile) return
    if (isSuperAdminPath && userProfile.role !== 'super_admin') {
      navigate('/dashboard', { replace: true })
      return
    }
    if (isAdminPath && userProfile.role !== 'admin' && userProfile.role !== 'super_admin') {
      navigate('/dashboard', { replace: true })
      return
    }
  }, [userProfile, isSuperAdminPath, isAdminPath, navigate])

  const pageTitle = variant === 'super_admin' ? 'Super Admin Settings' : 'Admin Settings'
  const [users, setUsers] = useState<User[]>([])
  const [billingCodes, setBillingCodes] = useState<BillingCode[]>([])
  const [clinics, setClinics] = useState<Clinic[]>([])
  const [clinicAddressesByClinic, setClinicAddressesByClinic] = useState<Record<string, string[]>>({})
  const [providers, setProviders] = useState<Provider[]>([])
  const [providersByClinic, setProvidersByClinic] = useState<Record<string, Provider[]>>({})
  const [providerLevelsMap, setProviderLevelsMap] = useState<Record<string, number>>({})
  const [providerLevelsLoadError, setProviderLevelsLoadError] = useState(false)
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([])
  const [lockedSheets, setLockedSheets] = useState<ProviderSheet[]>([])
  const [loading, setLoading] = useState(true)
  /** Set once users, codes and clinics have loaded, so the tab counts aren't shown as 0 before then. */
  const [dataLoaded, setDataLoaded] = useState(false)
  const [showUserForm, setShowUserForm] = useState(false)
  const [showBillingCodeForm, setShowBillingCodeForm] = useState(false)
  const [editingUser, setEditingUser] = useState<User | null>(null)
  const [editingBillingCode, setEditingBillingCode] = useState<BillingCode | null>(null)
  const [showClinicForm, setShowClinicForm] = useState(false)
  const [editingClinic, setEditingClinic] = useState<Clinic | null>(null)
  const [assignClinicUser, setAssignClinicUser] = useState<User | null>(null)
  const [showAssignClinicModal, setShowAssignClinicModal] = useState(false)
  const [clinicToDelete, setClinicToDelete] = useState<Clinic | null>(null)
  const [showDeleteClinicModal, setShowDeleteClinicModal] = useState(false)
  const [deleteClinicPassword, setDeleteClinicPassword] = useState('')
  const [deleteClinicError, setDeleteClinicError] = useState('')
  const [deleteClinicLoading, setDeleteClinicLoading] = useState(false)
  const [userToToggleActive, setUserToToggleActive] = useState<User | null>(null)
  const [showToggleActiveModal, setShowToggleActiveModal] = useState(false)
  const [toggleActivePassword, setToggleActivePassword] = useState('')
  const [toggleActiveError, setToggleActiveError] = useState('')
  const [toggleActiveLoading, setToggleActiveLoading] = useState(false)
  const [userToDelete, setUserToDelete] = useState<User | null>(null)
  const [showDeleteUserModal, setShowDeleteUserModal] = useState(false)
  const [deleteUserPassword, setDeleteUserPassword] = useState('')
  const [deleteUserError, setDeleteUserError] = useState('')
  const [deleteUserLoading, setDeleteUserLoading] = useState(false)
  const [changePasswordUserId, setChangePasswordUserId] = useState<string>('')
  const [changePasswordUserList, setChangePasswordUserList] = useState<User[]>([])
  const [changePasswordNew, setChangePasswordNew] = useState('')
  const [changePasswordConfirm, setChangePasswordConfirm] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [changePasswordError, setChangePasswordError] = useState('')
  const [changePasswordSuccess, setChangePasswordSuccess] = useState(false)
  const [changePasswordLoading, setChangePasswordLoading] = useState(false)
  const [showAddClinicAddressModal, setShowAddClinicAddressModal] = useState(false)

  useEffect(() => {
    const tab = (searchParams.get('tab') || 'users') as SettingsTabId
    const validForVariant: SettingsTabId[] =
      variant === 'super_admin'
        ? ['users', 'billing-codes', 'clinics', 'export', 'audit-logs', 'unlock', 'change-password']
        : variant === 'admin'
          ? ['users', 'billing-codes', 'clinics', 'export', 'audit-logs', 'month-close']
          : ['users', 'billing-codes', 'clinics', 'export', 'audit-logs']
    if (validForVariant.includes(tab) && tab !== activeTab) {
      setActiveTab(tab)
    } else if (variant === 'admin' && (tab === 'unlock' || tab === 'change-password')) {
      setActiveTab('users')
      setSearchParams({ tab: 'users' })
    } else if (variant === 'super_admin' && tab === 'month-close') {
      setActiveTab('users')
      setSearchParams({ tab: 'users' })
    }
  }, [searchParams, variant])

  useEffect(() => {
    if (variant) fetchData()
  }, [activeTab, variant])

  useEffect(() => {
    if (activeTab !== 'change-password' || variant !== 'super_admin') return
    const load = async () => {
      const { data, error } = await apiClient.from('users').select('*').order('email')
      if (!error && data) {
        setChangePasswordUserList((data as User[]) || [])
        setChangePasswordUserId((prev) => (prev ? prev : (data[0] as User)?.id ?? ''))
      }
    }
    load()
  }, [activeTab, variant])

  const fetchData = async () => {
    if (!variant) return
    if (activeTab === 'change-password') return
    setLoading(true)
    try {
      await Promise.all([
        fetchUsers(),
        fetchBillingCodes(),
        fetchClinics(),
      ])

      if (activeTab === 'audit-logs') {
        await fetchAuditLogs()
      } else if (activeTab === 'unlock' && variant === 'super_admin') {
        await fetchLockedSheets()
      } else if (activeTab === 'clinics') {
        await fetchClinics()
      }
      setDataLoaded(true)
    } finally {
      setLoading(false)
    }
  }

  const fetchUsers = async () => {
    try {
      const { data, error } = await apiClient.from('users').select('*').order('email').not('role', 'eq', 'super_admin')
      if (error) throw error
      let list = data || []
      if (variant === 'admin' && userProfile?.clinic_ids?.length) {
        list = list.filter((u: User) =>
          (u.clinic_ids || []).some((cid: string) => userProfile.clinic_ids.includes(cid))
        )
      }
      
      setUsers(list)
    } catch (error) {
      console.error('Error fetching users:', error)
    }
  }

  const fetchBillingCodes = async () => {
    try {
      const { data, error } = await apiClient.from('billing_codes').select('*').order('code')
      if (error) throw error
      setBillingCodes(data || [])
    } catch (error) {
      console.error('Error fetching billing codes:', error)
    }
  }

  const fetchClinics = async () => {
    try {
      let query = apiClient.from('clinics').select('*').order('name')
      if (variant === 'admin' && userProfile?.clinic_ids?.length) {
        query = query.in('id', userProfile.clinic_ids)
      }
      const { data, error } = await query
      if (error) throw error
      setClinics(data || [])

      const clinicIds = data?.length ? data.map((c: Clinic) => c.id) : []
      const addressesMap = await fetchClinicAddressesByClinicIds(clinicIds)
      setClinicAddressesByClinic(addressesMap)
      await fetchProvidersForClinics(clinicIds)
    } catch (error) {
      console.error('Error fetching clinics:', error)
    }
  }

  const fetchProvidersForClinics = async (clinicIds: string[]) => {
    try {
      let providerList: Provider[] = []
      if (variant === 'super_admin') {
        const { data, error } = await apiClient
          .from('providers')
          .select('*')
          .eq('active', true)
          .order('last_name')
          .order('first_name')
        if (!error) providerList = data || []
      } else {
        const { data, error } = await apiClient
          .from('providers')
          .select('*')
          .eq('active', true)
          .overlaps('clinic_ids', clinicIds)
          .order('last_name')
          .order('first_name')
        if (!error) providerList = data || []
      }

      // Group providers by clinic (a provider can appear in multiple clinics)
      const grouped: Record<string, Provider[]> = {}
      providerList.forEach(provider => {
        (provider.clinic_ids || []).forEach((cid: string) => {
          if (!grouped[cid]) grouped[cid] = []
          grouped[cid].push(provider)
        })
      })

      setProvidersByClinic(grouped)
      setProviders(providerList)

      // Provider level is on providers table (level column, 1 or 2)
      if (providerList.length > 0 && variant === 'super_admin') {
        const map: Record<string, number> = {}
        providerList.forEach((p: Provider) => {
          map[p.id] = p.level === 2 ? 2 : 1
        })
        setProviderLevelsMap(map)
        setProviderLevelsLoadError(false)
      } else {
        setProviderLevelsMap({})
        setProviderLevelsLoadError(false)
      }
    } catch (error) {
      console.error('Error fetching providers:', error)
    }
  }

  const fetchAuditLogs = async () => {
    try {
      const { data, error } = await apiClient
        .from('audit_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100)

      if (error) throw error
      setAuditLogs(data || [])
    } catch (error) {
      console.error('Error fetching audit logs:', error)
    }
  }

  const fetchLockedSheets = async () => {
    try {
      const { data, error } = await apiClient
        .from('provider_sheets')
        .select('*')
        .eq('locked', true)
        .order('updated_at', { ascending: false })

      if (error) throw error
      setLockedSheets(data || [])
    } catch (error) {
      console.error('Error fetching locked sheets:', error)
    }
  }

  const handleSaveUser = async (
    userData: Partial<User>,
    providerLevel?: number,
    providerCutPercent?: number,
    showVisitTypeColumn?: boolean,
    /**
     * Per-provider billing rate to write to `providers.invoice_rate`. `undefined` means "don't
     * touch it" (used when the role isn't provider, or super_admin variant doesn't manage rates);
     * `null` means "clear the override and inherit the clinic rate"; a number is the decimal rate
     * (e.g. 0.05 = 5%). Only consulted when the clinic has `invoice_per_provider = true`.
     */
    providerInvoiceRate?: number | null
  ) => {
    try {
      if (editingUser) {
        // users table does not have npi (it lives on providers); omit it from the users update
        const { npi: _npi, ...userDataForUsers } = userData as typeof userData & { npi?: string | null }
        const payload = { ...userDataForUsers }
        if (variant === 'super_admin' && userProfile?.id === editingUser.id && editingUser.role === 'super_admin') {
          payload.highlight_color = '#2d7e83'
        }
        const { error } = await apiClient
          .from('users')
          .update(payload)
          .eq('id', editingUser.id)

        if (error) throw error

        // For providers: keep providers table in sync (name, clinic_ids, level, provider_cut_percent) so Clinic Management shows correct names
        if (editingUser.role === 'provider' && editingUser.email) {
          const fullName = (userData.full_name ?? '').trim() || 'User'
          const spaceIdx = fullName.indexOf(' ')
          const first_name = spaceIdx > 0 ? fullName.slice(0, spaceIdx) : fullName
          const last_name = spaceIdx > 0 ? fullName.slice(spaceIdx + 1).trim() || '-' : '-'

          const providersForEmail = providers.filter(p => p.email === editingUser.email)
          const npi = (userData as { npi?: string | null }).npi ?? null
          for (const p of providersForEmail) {
            const updatePayload: { first_name?: string; last_name?: string; npi?: string | null; clinic_ids?: string[]; level?: number; provider_cut_percent?: number; show_visit_type_column?: boolean; invoice_rate?: number | null; updated_at: string } = {
              first_name,
              last_name,
              npi,
              updated_at: new Date().toISOString(),
            }
            if (userData.clinic_ids != null && Array.isArray(userData.clinic_ids)) {
              updatePayload.clinic_ids = userData.clinic_ids
            }
            if (variant === 'super_admin') {
              if (providerLevel !== undefined && (providerLevel === 1 || providerLevel === 2)) {
                updatePayload.level = providerLevel
              }
              if (providerCutPercent !== undefined && providerCutPercent >= 0 && providerCutPercent <= 1) {
                updatePayload.provider_cut_percent = providerCutPercent
              }
              if (showVisitTypeColumn !== undefined) {
                updatePayload.show_visit_type_column = showVisitTypeColumn
              }
              if (providerInvoiceRate !== undefined) {
                // null clears the override (provider falls back to the clinic rate); a finite
                // number in [0, 1] persists as the per-provider rate.
                updatePayload.invoice_rate =
                  providerInvoiceRate === null
                    ? null
                    : Number.isFinite(providerInvoiceRate) && providerInvoiceRate >= 0 && providerInvoiceRate <= 1
                      ? providerInvoiceRate
                      : null
              }
            }
            const { error: providerError } = await apiClient
              .from('providers')
              .update(updatePayload)
              .eq('id', p.id)
            if (providerError) throw providerError
          }
        }
        await fetchUsers()
        if (variant === 'super_admin') await fetchClinics()
        setShowUserForm(false)
        setEditingUser(null)
        toast('Changes saved')
      } else {
        // Add User: the server saves the account, provider details and pay in one step, then
        // emails the person a link to choose their own password.
        const email = (userData.email || '').trim()
        if (!email) {
          toast('Enter an email address.', 'error')
          return
        }
        const role = userData.role || 'billing_staff'
        const { data: created, error: createError } = await apiClient.auth.admin.createUser({
          email,
          full_name: userData.full_name ?? null,
          role,
          hourly_pay: userData.hourly_pay != null && userData.hourly_pay > 0 ? userData.hourly_pay : null,
          highlight_color: userData.highlight_color ?? '#eab308',
          ...(role === 'provider' && {
            provider: {
              level: providerLevel === 2 ? 2 : 1,
              provider_cut_percent:
                providerCutPercent != null && providerCutPercent >= 0 && providerCutPercent <= 1 ? providerCutPercent : 0.7,
              // null = inherit the clinic rate; a number in [0, 1] is the provider's own rate (0.05 = 5%).
              invoice_rate:
                providerInvoiceRate != null && Number.isFinite(providerInvoiceRate) && providerInvoiceRate >= 0 && providerInvoiceRate <= 1
                  ? providerInvoiceRate
                  : null,
              npi: (userData as { npi?: string | null }).npi ?? null,
              show_visit_type_column: showVisitTypeColumn ?? false,
            },
          }),
        })
        if (createError || !created) {
          toast(createError?.message || 'Could not add the user. Please try again.', 'error')
          return
        }
        if (created.inviteSent) {
          toast(`User added. We emailed ${email} a link to choose a password.`)
        } else {
          toast(`User added, but the email to ${email} could not be sent. Use the envelope button next to them to send it again.`, 'error')
        }
        await fetchUsers()
        if (variant === 'super_admin') await fetchClinics()
        setShowUserForm(false)
        setEditingUser(null)
      }
    } catch (error) {
      console.error('Error saving user:', error)
      toast('Could not save the user. Please try again.', 'error')
    }
  }

  /** Emails a link to choose a password: for someone who never set one, or as a password reset. */
  const handleSendSignInLink = async (user: User) => {
    if (variant !== 'super_admin' || !user.email) return
    const { error } = await apiClient.auth.admin.sendInvite(user.id)
    if (error) toast(error.message, 'error')
    else toast(`Link sent to ${user.email}. It works once and expires in 3 days.`)
  }

  const handleSaveAssignClinics = async (user: User, clinicIds: string[]) => {
    try {
      const previousClinicIds = Array.isArray(user.clinic_ids) ? user.clinic_ids : []
      const newlyAssignedClinicIds = clinicIds.filter((cid) => !previousClinicIds.includes(cid))

      // Always update users table – this is the source of truth for clinic access for all roles (admin, billing_staff, office_staff, provider)
      const { error: userError } = await apiClient
        .from('users')
        .update({ clinic_ids: clinicIds })
        .eq('id', user.id)

      if (userError) throw userError

      // For providers, also update the providers table so provider sheet/schedule and sidebar use correct clinic_ids
      if (user.role === 'provider' && user.email) {
        let providerId: string | null = null
        const { data: existingProvider } = await apiClient.from('providers').select('id').eq('email', user.email).limit(1).maybeSingle()
        if (existingProvider) {
          providerId = existingProvider.id
          const { error: providerError } = await apiClient.from('providers').update({ clinic_ids: clinicIds }).eq('email', user.email)
          if (providerError) throw providerError
        } else {
          const fullName = (user.full_name ?? '').trim() || 'User'
          const spaceIdx = fullName.indexOf(' ')
          const first_name = spaceIdx > 0 ? fullName.slice(0, spaceIdx) : fullName
          const last_name = spaceIdx > 0 ? fullName.slice(spaceIdx + 1).trim() || '-' : '-'
          const { data: insertedProvider, error: insertErr } = await apiClient
            .from('providers')
            .insert({
              email: user.email,
              first_name,
              last_name,
              clinic_ids: clinicIds,
            })
            .select('id')
            .maybeSingle()
          if (insertErr) throw insertErr
          providerId = insertedProvider?.id ?? null
        }

        // Ensure newly assigned clinics have a provider sheet for the current month.
        if (providerId && newlyAssignedClinicIds.length > 0) {
          const now = new Date()
          const month = now.getMonth() + 1
          const year = now.getFullYear()

          for (const clinicId of newlyAssignedClinicIds) {
            const clinicPayroll = (clinics.find((c) => c.id === clinicId)?.payroll ?? 1) as 1 | 2
            const { data: existingSheet, error: findSheetError } = await apiClient
              .from('provider_sheets')
              .select('id')
              .eq('clinic_id', clinicId)
              .eq('provider_id', providerId)
              .eq('month', month)
              .eq('year', year)
              .eq('payroll', clinicPayroll)
              .limit(1)
              .maybeSingle()

            if (findSheetError) {
              throw findSheetError
            }

            if (!existingSheet) {
              const { error: createSheetError } = await apiClient.from('provider_sheets').insert({
                clinic_id: clinicId,
                provider_id: providerId,
                month,
                year,
                payroll: clinicPayroll,
                locked: false,
                locked_columns: [],
              })
              if (createSheetError && createSheetError.code !== '23505') {
                throw createSheetError
              }
            }
          }
        }
      }

      await fetchUsers()
      setShowAssignClinicModal(false)
      setAssignClinicUser(null)
      toast(`Clinics saved for ${user.full_name || user.email}`)
    } catch (error) {
      console.error('Error assigning clinics:', error)
      toast('Could not save the clinics. Please try again.', 'error')
    }
  }

  const openToggleActiveModal = (user: User) => {
    if (variant !== 'super_admin') return
    setUserToToggleActive(user)
    setShowToggleActiveModal(true)
    setToggleActivePassword('')
    setToggleActiveError('')
  }

  const openDeleteUserModal = (user: User) => {
    if (variant !== 'super_admin') return
    if (user.id === userProfile?.id) return
    setUserToDelete(user)
    setShowDeleteUserModal(true)
    setDeleteUserPassword('')
    setDeleteUserError('')
  }

  const closeDeleteUserModal = () => {
    setShowDeleteUserModal(false)
    setUserToDelete(null)
    setDeleteUserPassword('')
    setDeleteUserError('')
  }

  const handleConfirmDeleteUser = async () => {
    if (!userToDelete || !userProfile?.email) return
    if (!deleteUserPassword.trim()) {
      setDeleteUserError('Please enter your password.')
      return
    }
    setDeleteUserError('')
    setDeleteUserLoading(true)
    try {
      // The server checks the password; wrong tries count toward the sign-in lockout.
      const { error } = await apiClient.auth.admin.deleteUser({ userId: userToDelete.id, password: deleteUserPassword })
      if (error) {
        setDeleteUserError(error.message || 'Failed to delete user.')
        setDeleteUserLoading(false)
        return
      }
      closeDeleteUserModal()
      toast(`${userToDelete.full_name || userToDelete.email} deleted`)
      await fetchUsers()
      if (variant === 'super_admin') await fetchClinics()
    } catch (error) {
      console.error('Error deleting user:', error)
      setDeleteUserError('Failed to delete user. Please try again.')
    } finally {
      setDeleteUserLoading(false)
    }
  }

  const handleToggleShowVisitType = async (user: User) => {
    if (user.role !== 'provider' || !user.email) return
    const providersForEmail = providers.filter(p => p.email === user.email)
    if (providersForEmail.length === 0) return
    const current = providersForEmail[0].show_visit_type_column ?? false
    const next = !current
    try {
      const { error } = await apiClient
        .from('providers')
        .update({ show_visit_type_column: next, updated_at: new Date().toISOString() })
        .eq('email', user.email)
      if (error) throw error
      setProviders(prev =>
        prev.map(p => (p.email === user.email ? { ...p, show_visit_type_column: next } : p))
      )
      toast(`Visit Type column ${next ? 'on' : 'off'} for ${user.full_name || user.email}`)
    } catch (err) {
      console.error('Error toggling show visit type:', err)
      toast('Could not change the Visit Type column. Please try again.', 'error')
    }
  }

  const handleConfirmToggleActive = async () => {
    if (!userToToggleActive || !userProfile?.email) return
    if (!toggleActivePassword.trim()) {
      setToggleActiveError('Please enter your password.')
      return
    }
    setToggleActiveError('')
    setToggleActiveLoading(true)
    try {
      // The server checks the password, then updates the user and their provider row together.
      const nextActive = !(userToToggleActive.active !== false)
      const { error } = await apiClient.auth.admin.setActive({
        userId: userToToggleActive.id,
        active: nextActive,
        password: toggleActivePassword,
      })
      if (error) {
        setToggleActiveError(error.message || 'Failed to update user active status.')
        setToggleActiveLoading(false)
        return
      }
      setShowToggleActiveModal(false)
      setUserToToggleActive(null)
      setToggleActivePassword('')
      const who = userToToggleActive.full_name || userToToggleActive.email
      toast(nextActive ? `${who} restored` : `${who} archived and signed out`)
      await fetchUsers()
      if (variant === 'super_admin') await fetchClinics()
    } catch (error) {
      console.error('Error toggling user active:', error)
      setToggleActiveError('Failed to update user active status. Please try again.')
    } finally {
      setToggleActiveLoading(false)
    }
  }

  const handleSaveBillingCode = async (codeData: Partial<BillingCode>) => {
    try {
      if (editingBillingCode) {
        const { error } = await apiClient
          .from('billing_codes')
          .update(codeData)
          .eq('id', editingBillingCode.id)

        if (error) throw error
      } else {
        const { error } = await apiClient
          .from('billing_codes')
          .insert(codeData)

        if (error) throw error
      }
      await fetchBillingCodes()
      setShowBillingCodeForm(false)
      setEditingBillingCode(null)
      toast(editingBillingCode ? 'Billing code saved' : 'Billing code added')
    } catch (error) {
      console.error('Error saving billing code:', error)
      toast('Could not save the billing code. Please try again.', 'error')
    }
  }

  const handleSaveClinic = async (clinicData: Partial<Clinic>) => {
    try {
      if (editingClinic) {
        const { error } = await apiClient
          .from('clinics')
          .update({
            name: clinicData.name ?? editingClinic.name,
            phone: clinicData.phone ?? editingClinic.phone,
            fax: clinicData.fax ?? editingClinic.fax ?? null,
            npi: clinicData.npi ?? editingClinic.npi ?? null,
            ein: clinicData.ein ?? editingClinic.ein ?? null,
            payroll: clinicData.payroll ?? editingClinic.payroll ?? 1,
            invoice_rate: clinicData.invoice_rate !== undefined ? clinicData.invoice_rate : editingClinic.invoice_rate ?? null,
            invoice_per_provider:
              clinicData.invoice_per_provider !== undefined
                ? clinicData.invoice_per_provider
                : editingClinic.invoice_per_provider ?? false,
            show_copay_coinsurance_columns:
              clinicData.show_copay_coinsurance_columns !== undefined
                ? clinicData.show_copay_coinsurance_columns
                : editingClinic.show_copay_coinsurance_columns ?? true,
            paystub_logo_url:
              clinicData.paystub_logo_url !== undefined
                ? clinicData.paystub_logo_url
                : editingClinic.paystub_logo_url ?? null,
            paystub_accent_color:
              clinicData.paystub_accent_color !== undefined
                ? clinicData.paystub_accent_color
                : editingClinic.paystub_accent_color ?? null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', editingClinic.id)

        if (error) throw error
      } else {
        const { error } = await apiClient
          .from('clinics')
          .insert({
            name: clinicData.name ?? '',
            phone: clinicData.phone ?? null,
            fax: clinicData.fax ?? null,
            npi: clinicData.npi ?? null,
            ein: clinicData.ein ?? null,
            payroll: clinicData.payroll ?? 1,
            invoice_rate: clinicData.invoice_rate ?? null,
            invoice_per_provider: clinicData.invoice_per_provider ?? false,
            show_copay_coinsurance_columns: clinicData.show_copay_coinsurance_columns ?? true,
            paystub_logo_url: clinicData.paystub_logo_url ?? null,
            paystub_accent_color: clinicData.paystub_accent_color ?? null,
          })

        if (error) throw error
      }
      setShowClinicForm(false)
      setEditingClinic(null)
      toast(editingClinic ? 'Clinic saved' : 'Clinic added')
      await fetchClinics()
    } catch (error) {
      console.error('Error saving clinic:', error)
      throw error
    }
  }

  const handleConfirmDeleteClinic = async () => {
    if (!clinicToDelete || !userProfile?.email) return
    if (!deleteClinicPassword.trim()) {
      setDeleteClinicError('Please enter your password.')
      return
    }
    setDeleteClinicError('')
    setDeleteClinicLoading(true)
    try {
      // Confirms the password without a new sign-in, so no code is emailed. Wrong tries count toward the lockout.
      const { error: signInError } = await apiClient.auth.verifyPassword(deleteClinicPassword)
      if (signInError) {
        setDeleteClinicError(signInError.message || 'Incorrect password.')
        setDeleteClinicLoading(false)
        return
      }
      const { error: deleteError } = await apiClient.from('clinics').delete().eq('id', clinicToDelete.id)
      if (deleteError) {
        setDeleteClinicError(deleteError.message || 'Failed to delete clinic. Please try again.')
        setDeleteClinicLoading(false)
        return
      }
      setShowDeleteClinicModal(false)
      setClinicToDelete(null)
      setDeleteClinicPassword('')
      toast(`${clinicToDelete.name} deleted`)
      await fetchClinics()
    } catch (error) {
      console.error('Error deleting clinic:', error)
      setDeleteClinicError('Failed to delete clinic. Please try again.')
    } finally {
      setDeleteClinicLoading(false)
    }
  }

  const handleDeleteBillingCode = async (id: string) => {
    try {
      const { error } = await apiClient
        .from('billing_codes')
        .delete()
        .eq('id', id)

      if (error) throw error
      await fetchBillingCodes()
      toast('Billing code deleted')
    } catch (error) {
      console.error('Error deleting billing code:', error)
      toast('Could not delete the billing code. Please try again.', 'error')
    }
  }

  const handleUnlockSheet = async (sheetId: string) => {
    try {
      const { error } = await apiClient
        .from('provider_sheets')
        .update({
          locked: false,
          locked_columns: [],
          updated_at: new Date().toISOString(),
        })
        .eq('id', sheetId)

      if (error) throw error
      await fetchLockedSheets()
      toast('Sheet unlocked')
    } catch (error) {
      console.error('Error unlocking sheet:', error)
      toast('Could not unlock the sheet. Please try again.', 'error')
    }
  }

  const baseTabs = [
    { id: 'users' as const, label: 'User Management', icon: Users },
    { id: 'billing-codes' as const, label: 'Billing Codes', icon: Palette },
    { id: 'clinics' as const, label: 'Clinic Management', icon: Building2 },
    { id: 'export' as const, label: 'Export Data', icon: Download },
    { id: 'audit-logs' as const, label: 'Audit Logs', icon: FileText },
  ]
  const tabs =
    variant === 'super_admin'
      ? [...baseTabs,  { id: 'change-password' as const, label: 'Change Password', icon: Key }]
      // : variant === 'admin'
      //   ? [...baseTabs, { id: 'month-close' as const, label: 'Month Close', icon: Calendar }]
        : baseTabs

  const handleTabChange = (tabId: string) => {
    setActiveTab(tabId as SettingsTabId)
    setSearchParams({ tab: tabId })
  }

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    setChangePasswordError('')
    setChangePasswordSuccess(false)
    if (!changePasswordUserId) {
      setChangePasswordError('Please select a user.')
      return
    }
    if (!changePasswordNew || changePasswordNew.length < MIN_PASSWORD_LENGTH) {
      setChangePasswordError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
      return
    }
    if (changePasswordNew !== changePasswordConfirm) {
      setChangePasswordError('New password and confirmation do not match.')
      return
    }
    setChangePasswordLoading(true)
    try {
      // The server holds the password to the same rules as everyone's and signs that person out everywhere.
      const { error } = await apiClient.auth.admin.setPassword(changePasswordUserId, changePasswordNew)
      if (error) {
        setChangePasswordError(error.message || 'Failed to update password.')
        setChangePasswordLoading(false)
        return
      }
      setChangePasswordNew('')
      setChangePasswordConfirm('')
      setChangePasswordSuccess(true)
    } catch (err) {
      setChangePasswordError(err instanceof Error ? err.message : 'Failed to change password.')
    } finally {
      setChangePasswordLoading(false)
    }
  }

  // ---------- Page view state (filters, confirm pop-up) ----------
  const [userSearch, setUserSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState<UserRole | ''>('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)

  const runPendingConfirm = async () => {
    if (!pendingConfirm || confirmBusy) return
    setConfirmBusy(true)
    try {
      await pendingConfirm.run()
    } finally {
      setConfirmBusy(false)
      setPendingConfirm(null)
    }
  }

  const askSendSignInLink = (user: User) =>
    setPendingConfirm({
      title: 'Email a sign-in link',
      description: `${user.full_name || user.email} · ${user.email}`,
      body: (
        <Callout icon={<Mail size={16} />}>
          They&apos;ll get a link to choose a new password. It works once and expires in 3 days. Any earlier link stops
          working.
        </Callout>
      ),
      confirmLabel: 'Send link',
      run: () => handleSendSignInLink(user),
    })

  const askDeleteBillingCode = (code: BillingCode) =>
    setPendingConfirm({
      title: 'Delete billing code',
      description: code.description ? `${code.code} · ${code.description}` : code.code,
      body: <p className="text-sm text-slate-600">This can&apos;t be undone.</p>,
      confirmLabel: 'Delete code',
      danger: true,
      run: () => handleDeleteBillingCode(code.id),
    })

  const askUnlockSheet = (sheet: ProviderSheet) =>
    setPendingConfirm({
      title: 'Unlock sheet',
      description: `Sheet for ${sheet.month}/${sheet.year}`,
      body: <p className="text-sm text-slate-600">Its locked columns can be edited again.</p>,
      confirmLabel: 'Unlock',
      run: () => handleUnlockSheet(sheet.id),
    })

  // ---------- Exports ----------
  const downloadCsv = (name: string, rows: Record<string, unknown>[]) => {
    if (rows.length === 0) {
      toast('There is nothing to export yet.', 'error')
      return
    }
    const blob = new Blob([toCSV(rows)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${name}-${new Date().toISOString().split('T')[0]}.csv`
    a.click()
    URL.revokeObjectURL(url)
    toast(`Downloaded ${a.download}`)
  }

  const exportUsers = async () => {
    const { data, error } = await apiClient
      .from('users')
      .select('full_name,email,role,hourly_pay')
      .order('email', { ascending: true })
    if (error) throw error
    downloadCsv(
      'users',
      (data ?? []).map((u, i) => ({
        'No.': i + 1,
        'Full name': u.full_name ?? '',
        Email: u.email ?? '',
        Role: u.role ?? '',
        'Hourly pay': u.hourly_pay ?? '',
      }))
    )
  }

  const exportClinics = async () => {
    const { data, error } = await apiClient
      .from('clinics')
      .select('name,phone,fax,npi,ein,payroll,invoice_rate')
      .order('name', { ascending: true })
    if (error) throw error
    downloadCsv(
      'clinics',
      (data ?? []).map((c, i) => ({
        'No.': i + 1,
        name: c.name ?? '',
        phone: c.phone ?? '',
        fax: c.fax ?? '',
        npi: c.npi ?? '',
        ein: c.ein ?? '',
        payroll: c.payroll ?? '',
        invoice_rate: c.invoice_rate ?? '',
      }))
    )
  }

  const exportPatients = async () => {
    // `select('*')` matches Patient tab / API behavior; subset lists were returning rows with empty
    // demographic fields in some environments. Omit id, clinic_id, patient_id, timestamps when mapping.
    const { data, error } = await apiClient.from('patients').select('*').order('created_at', { ascending: false })
    if (error) throw error
    const hasIdentity = (p: Record<string, unknown>) =>
      hasNonEmpty(p['first_name']) || hasNonEmpty(p['last_name']) || hasNonEmpty(p['phone']) || hasNonEmpty(p['email']) || hasNonEmpty(p['address'])
    const sorted = ((data ?? []) as Record<string, unknown>[])
      .filter((p) => !isEmptyPatientExportRecord(p))
      .sort((a, b) => {
        const aHas = hasIdentity(a)
        const bHas = hasIdentity(b)
        if (aHas !== bHas) return aHas ? -1 : 1
        const aLast = String(a['last_name'] ?? '').toLowerCase()
        const bLast = String(b['last_name'] ?? '').toLowerCase()
        if (aLast !== bLast) return aLast.localeCompare(bLast)
        return String(a['first_name'] ?? '').toLowerCase().localeCompare(String(b['first_name'] ?? '').toLowerCase())
      })
    downloadCsv('patients', sorted.map((p, i) => patientRecordToExportRow(p, i)))
  }

  const exportAuditLogs = async () => {
    const { data, error } = await apiClient.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(1000)
    if (error) throw error
    downloadCsv('audit-logs', (data ?? []) as Record<string, unknown>[])
  }

  const [exporting, setExporting] = useState<string | null>(null)
  const runExport = async (key: string, title: string, run: () => Promise<void>) => {
    setExporting(key)
    try {
      await run()
    } catch (error) {
      console.error(`Error exporting ${key}:`, error)
      toast(`Could not export ${title.toLowerCase()}. Please try again.`, 'error')
    } finally {
      setExporting(null)
    }
  }

  const exportOptions = [
    { key: 'users', title: 'Users', icon: Users, text: 'Everyone with an account: name, email, role and hourly pay.', run: exportUsers },
    { key: 'clinics', title: 'Clinics', icon: Building2, text: 'Every clinic with its phone, fax, NPI, EIN, payroll and invoice rate.', run: exportClinics },
    { key: 'patients', title: 'Patients', icon: Stethoscope, text: 'The patient database for all clinics, without internal IDs.', run: exportPatients },
    { key: 'audit-logs', title: 'Audit logs', icon: FileText, text: 'The last 1,000 recorded changes, with who made them and when.', run: exportAuditLogs },
  ]

  if (variant === null) {
    return (
      <div className="flex min-h-[200px] items-center justify-center">
        <Loader2 className="animate-spin text-white/70" size={32} aria-label="Loading" />
      </div>
    )
  }

  // ---------- Derived data for the views ----------
  const clinicNameById: Record<string, string> = Object.fromEntries(clinics.map((c) => [c.id, c.name]))
  const sortedUsers = [...users].sort((a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email))
  const query = userSearch.trim().toLowerCase()
  const visibleUsers = sortedUsers.filter(
    (u) =>
      (!query || (u.full_name ?? '').toLowerCase().includes(query) || u.email.toLowerCase().includes(query)) &&
      (!roleFilter || u.role === roleFilter) &&
      (statusFilter === 'all' || (statusFilter === 'archived') === (u.active === false))
  )
  const activeCount = users.filter((u) => u.active !== false).length
  const rolesInList = (Object.keys(ROLE_LABELS) as UserRole[]).filter((r) => users.some((u) => u.role === r))
  const userStats = [
    { key: 'all', n: users.length, label: 'All users', icon: Users, tone: 'bg-navy-50 text-navy-700', on: statusFilter === 'all' && !roleFilter, apply: () => { setStatusFilter('all'); setRoleFilter('') } },
    { key: 'active', n: activeCount, label: 'Active', icon: UserCheck, tone: 'bg-green-50 text-green-700', on: statusFilter === 'active' && !roleFilter, apply: () => { setStatusFilter('active'); setRoleFilter('') } },
    { key: 'archived', n: users.length - activeCount, label: 'Archived', icon: Archive, tone: 'bg-amber-50 text-amber-700', on: statusFilter === 'archived' && !roleFilter, apply: () => { setStatusFilter('archived'); setRoleFilter('') } },
    { key: 'providers', n: users.filter((u) => u.role === 'provider').length, label: 'Providers', icon: Stethoscope, tone: 'bg-steel-50 text-steel-700', on: roleFilter === 'provider' && statusFilter === 'all', apply: () => { setStatusFilter('all'); setRoleFilter('provider') } },
  ]
  const tabCounts: Partial<Record<SettingsTabId, number>> = {
    users: users.length,
    'billing-codes': billingCodes.length,
    clinics: clinics.length,
  }
  const auditUserLabel = (userId: string) => {
    if (userId === userProfile?.id) return userProfile.full_name || userProfile.email
    const u = users.find((x) => x.id === userId)
    return u ? u.full_name || u.email : `${userId.slice(0, 8)}…`
  }
  const userColumns = variant === 'super_admin' ? 6 : 5
  const showLoading = loading && activeTab !== 'change-password'

  return (
    <div className="mx-auto max-w-[1400px]">
      <div className="mb-[22px]">
        <div className="mb-1 text-xs text-white/60">Admin / Settings</div>
        <h1 className="text-2xl font-bold tracking-tight text-white">{pageTitle}</h1>
        <p className="mt-1 text-sm text-white/75">People, clinics, billing codes and records, in one place.</p>
      </div>

      <nav
        aria-label="Settings sections"
        className="mb-4 flex flex-wrap gap-1 rounded-[10px] border border-line bg-white p-1.5 text-ink shadow-card"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon
          const on = activeTab === tab.id
          const count = tabCounts[tab.id]
          return (
            <Fragment key={tab.id}>
              {(tab.id === 'export' || tab.id === 'change-password') && <span className="mx-1 my-1.5 w-px bg-line" aria-hidden />}
              <button
                type="button"
                onClick={() => handleTabChange(tab.id)}
                aria-current={on ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2 whitespace-nowrap rounded-[7px] px-3 py-2 text-sm transition-colors',
                  'focus:outline-none focus-visible:ring-[3px] focus-visible:ring-navy-600/25',
                  on ? 'bg-navy-50 font-semibold text-navy-700' : 'text-slate-600 hover:bg-slate-100 hover:text-ink'
                )}
              >
                <Icon size={18} />
                {tab.label}
                {count != null && dataLoaded && !showLoading && (
                  <span
                    className={cn(
                      'rounded-full px-2 text-xs leading-5',
                      on ? 'bg-navy-100 text-navy-700' : 'bg-slate-100 text-slate-600'
                    )}
                  >
                    {count}
                  </span>
                )}
              </button>
            </Fragment>
          )
        })}
      </nav>

      {showLoading ? (
        <Panel>
          <div className="flex items-center justify-center gap-3 py-16 text-sm text-slate-500">
            <Loader2 className="animate-spin" size={18} />
            Loading…
          </div>
        </Panel>
      ) : (
        <>
          {activeTab === 'users' && (
            <Panel>
              <PanelHeader
                title="User Management"
                description={
                  variant === 'super_admin'
                    ? 'Add people, set their role and clinics, and send sign-in links.'
                    : 'The people who work in your clinics.'
                }
                actions={
                  // Only a super admin can add accounts; the server refuses anyone else.
                  variant === 'super_admin' && (
                    <Button
                      variant="primary"
                      onClick={() => {
                        setEditingUser(null)
                        setShowUserForm(true)
                      }}
                    >
                      <Plus size={18} />
                      Add user
                    </Button>
                  )
                }
              />

              <div className="grid grid-cols-2 gap-3 px-[22px] pb-[18px] xl:grid-cols-4">
                {userStats.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={s.apply}
                    aria-pressed={s.on}
                    className={cn(
                      'flex items-center gap-3 rounded-[10px] border px-3.5 py-3 text-left transition-colors',
                      'focus:outline-none focus-visible:ring-[3px] focus-visible:ring-navy-600/25',
                      s.on
                        ? 'border-navy-600 bg-navy-50 ring-1 ring-inset ring-navy-600'
                        : 'border-line bg-slate-50 hover:border-navy-200 hover:bg-white'
                    )}
                  >
                    <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-[9px]', s.tone)}>
                      <s.icon size={18} />
                    </span>
                    <span>
                      <span className="block text-xl font-bold leading-tight text-ink">{s.n}</span>
                      <span className="text-[13px] text-slate-600">{s.label}</span>
                    </span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 border-y border-line bg-slate-50 px-[22px] py-3">
                <div className="relative min-w-[220px] max-w-[360px] flex-1">
                  <Search size={16} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                  <input
                    type="search"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Search by name or email"
                    aria-label="Search users"
                    className={cn(inputClass, 'pl-[34px]')}
                  />
                </div>
                <select
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value as UserRole | '')}
                  aria-label="Filter by role"
                  className={cn(inputClass, 'w-auto cursor-pointer pr-8')}
                >
                  <option value="">All roles</option>
                  {rolesInList.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
                <div role="group" aria-label="Filter by status" className="inline-flex rounded-[7px] border border-line-strong bg-white p-0.5">
                  {STATUS_FILTERS.map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={statusFilter === value}
                      onClick={() => setStatusFilter(value)}
                      className={cn(
                        'h-[30px] rounded-[5px] px-3 text-sm transition-colors',
                        statusFilter === value ? 'bg-navy-600 font-semibold text-white' : 'text-slate-600 hover:text-ink'
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className={tableClass}>
                  <thead>
                    <tr>
                      <th className={cn(thClass, 'pl-[22px]')}>User</th>
                      <th className={thClass}>Role</th>
                      <th className={thClass}>Status</th>
                      {variant === 'super_admin' && <th className={thClass}>Provider</th>}
                      <th className={thClass}>Clinics</th>
                      <th className={cn(thClass, 'pr-[22px] text-right')}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleUsers.map((user) => {
                      const isActive = user.active !== false
                      const isSelf = user.id === userProfile?.id
                      const provider = user.role === 'provider' ? providers.find((p) => p.email === user.email) : undefined
                      const level = provider ? providerLevelsMap[provider.id] ?? (providerLevelsLoadError ? null : 1) : null
                      const cutPercent = provider ? Math.round((provider.provider_cut_percent ?? 0.7) * 100) : null
                      const named = user.clinic_ids.filter((id) => clinicNameById[id])
                      const moreClinics = user.clinic_ids.length - Math.min(named.length, 2)
                      return (
                        <tr key={user.id} className={cn(!isActive && 'text-slate-500')}>
                          <td className={cn(tdClass, 'pl-[22px]')}>
                            <div className="flex min-w-[220px] items-center gap-3">
                              <Avatar
                                name={user.full_name || user.email}
                                color={user.highlight_color || DEFAULT_HIGHLIGHT}
                                className={cn(!isActive && 'opacity-60 grayscale')}
                              />
                              <div className="min-w-0">
                                <div className={cn('font-semibold', isActive ? 'text-ink' : 'text-slate-500')}>
                                  {user.full_name || '—'}
                                </div>
                                <div className="truncate text-[13px] text-slate-500">{user.email}</div>
                              </div>
                            </div>
                          </td>
                          <td className={tdClass}>
                            <RolePill role={user.role} />
                          </td>
                          <td className={tdClass}>
                            {isActive ? (
                              <Pill tone="green" dot>Active</Pill>
                            ) : (
                              <Pill tone="gray" dot>Archived</Pill>
                            )}
                          </td>
                          {variant === 'super_admin' && (
                            <td className={tdClass}>
                              {provider ? (
                                <div className="flex flex-col gap-1.5 whitespace-nowrap">
                                  <span title={level == null ? 'Level could not be loaded' : undefined}>
                                    {level == null ? '—' : level === 2 ? 'Full' : 'Partial'} · {cutPercent}% cut
                                  </span>
                                  <span className="inline-flex items-center gap-2 text-[13px] text-slate-600">
                                    <Switch
                                      checked={provider.show_visit_type_column ?? false}
                                      onChange={() => void handleToggleShowVisitType(user)}
                                      label={`Visit Type column for ${user.full_name || user.email}`}
                                    />
                                    Visit type
                                  </span>
                                </div>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                          )}
                          <td className={tdClass}>
                            {user.clinic_ids.length === 0 ? (
                              <span className="text-slate-400">None</span>
                            ) : (
                              <div
                                className="flex gap-1.5"
                                title={user.clinic_ids.map((id) => clinicNameById[id] ?? 'Another clinic').join(', ')}
                              >
                                {named.slice(0, 2).map((id) => (
                                  <span key={id} className={chipClass}>
                                    {clinicNameById[id]}
                                  </span>
                                ))}
                                {moreClinics > 0 && (
                                  <span className={chipClass}>
                                    {named.length === 0 ? `${moreClinics} clinic${moreClinics === 1 ? '' : 's'}` : `+${moreClinics}`}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className={cn(tdClass, 'pr-[22px]')}>
                            <div className="flex justify-end gap-0.5">
                              <IconButton
                                label="Edit"
                                onClick={() => {
                                  setEditingUser(user)
                                  setShowUserForm(true)
                                }}
                              >
                                <Edit size={16} />
                              </IconButton>
                              {ASSIGNABLE_ROLES.includes(user.role) ? (
                                <IconButton
                                  label="Assign clinics"
                                  onClick={() => {
                                    setAssignClinicUser(user)
                                    setShowAssignClinicModal(true)
                                  }}
                                >
                                  <Link2 size={16} />
                                </IconButton>
                              ) : (
                                <IconGap />
                              )}
                              {variant === 'super_admin' && !isSelf && (
                                <>
                                  {isActive ? (
                                    <IconButton label="Email a sign-in link" onClick={() => askSendSignInLink(user)}>
                                      <Mail size={16} />
                                    </IconButton>
                                  ) : (
                                    <IconGap />
                                  )}
                                  <IconButton
                                    label={isActive ? 'Archive' : 'Restore'}
                                    tone={isActive ? 'warn' : 'ok'}
                                    onClick={() => openToggleActiveModal(user)}
                                  >
                                    {isActive ? <Archive size={16} /> : <ArchiveRestore size={16} />}
                                  </IconButton>
                                  <IconButton label="Delete permanently" tone="danger" onClick={() => openDeleteUserModal(user)}>
                                    <Trash2 size={16} />
                                  </IconButton>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                    {visibleUsers.length === 0 && (
                      <tr>
                        <td colSpan={userColumns} className="px-6 py-10 text-center text-slate-500">
                          {users.length === 0 ? 'No users yet.' : 'No users match. Try another search or filter.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap justify-between gap-2 border-t border-line px-[22px] py-3 text-[13px] text-slate-500">
                <span>
                  Showing {visibleUsers.length} of {users.length} users
                </span>
                {variant === 'super_admin' && <span>The ring around each person&apos;s initials is their highlight color.</span>}
              </div>
            </Panel>
          )}

          {activeTab === 'billing-codes' && (
            <Panel>
              <PanelHeader
                title="Billing Codes"
                description="The colors here are the ones billing sheets use for each code."
                actions={
                  <Button
                    variant="primary"
                    onClick={() => {
                      setEditingBillingCode(null)
                      setShowBillingCodeForm(true)
                    }}
                  >
                    <Plus size={18} />
                    Add code
                  </Button>
                }
              />
              {billingCodes.length === 0 ? (
                <p className="px-[22px] pb-10 pt-4 text-center text-sm text-slate-500">No billing codes yet.</p>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3 px-[22px] pb-[22px]">
                  {billingCodes.map((code) => (
                    <div
                      key={code.id}
                      className="group overflow-hidden rounded-[10px] border border-line bg-white transition hover:border-line-strong hover:shadow-raised"
                    >
                      <div
                        className="flex h-11 items-center px-3.5 font-mono text-base font-bold"
                        style={{ backgroundColor: code.color, color: code.text_color || readableTextColor(code.color) }}
                      >
                        {code.code}
                      </div>
                      <div className="flex items-center gap-2 py-2.5 pl-3.5 pr-2">
                        <p className="min-w-0 flex-1 text-[13px] text-slate-600">
                          {code.description || <span className="text-slate-400">No description</span>}
                          <br />
                          <span className="font-mono text-xs text-slate-500">{code.color.toUpperCase()}</span>
                        </p>
                        <div className="flex gap-0.5 transition-opacity md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
                          <IconButton
                            label="Edit"
                            onClick={() => {
                              setEditingBillingCode(code)
                              setShowBillingCodeForm(true)
                            }}
                          >
                            <Edit size={16} />
                          </IconButton>
                          <IconButton label="Delete" tone="danger" onClick={() => askDeleteBillingCode(code)}>
                            <Trash2 size={16} />
                          </IconButton>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          )}

          {activeTab === 'clinics' && (
            <Panel>
              <PanelHeader
                title="Clinic Management"
                description="Clinics, their addresses, payroll schedule and invoice rate."
                actions={
                  <>
                    {variant === 'super_admin' && (
                      <Button onClick={() => setShowAddClinicAddressModal(true)}>
                        <MapPin size={18} />
                        Add clinic address
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      onClick={() => {
                        setEditingClinic(null)
                        setShowClinicForm(true)
                      }}
                    >
                      <Plus size={18} />
                      Add clinic
                    </Button>
                  </>
                }
              />
              <div className="overflow-x-auto border-t border-line">
                <table className={tableClass}>
                  <thead>
                    <tr>
                      <th className={cn(thClass, 'pl-[22px]')}>Clinic</th>
                      <th className={thClass}>Phone</th>
                      <th className={thClass}>Providers</th>
                      <th className={thClass}>Payroll</th>
                      <th className={thClass}>Invoice rate</th>
                      <th className={thClass}>Created</th>
                      <th className={cn(thClass, 'pr-[22px] text-right')}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clinics.map((clinic) => {
                      const clinicProviders = providersByClinic[clinic.id] || []
                      const address = clinicAddressesByClinic[clinic.id]?.[0]?.trim()
                      return (
                        <tr key={clinic.id}>
                          <td className={cn(tdClass, 'pl-[22px]')}>
                            <div className="flex min-w-[220px] items-center gap-3">
                              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] bg-navy-50 text-navy-700">
                                <Building2 size={16} />
                              </span>
                              <div className="min-w-0">
                                <div className="font-semibold text-ink">{clinic.name}</div>
                                <div className="text-[13px] text-slate-500">{address || 'No address yet'}</div>
                              </div>
                            </div>
                          </td>
                          <td className={cn(tdClass, 'whitespace-nowrap')}>{clinic.phone || <span className="text-slate-400">—</span>}</td>
                          <td className={tdClass}>
                            {clinicProviders.length === 0 ? (
                              <span className="text-slate-400">None</span>
                            ) : (
                              <div
                                className="flex max-w-[320px] flex-wrap gap-1.5"
                                title={clinicProviders.map((p) => `${p.first_name} ${p.last_name}`).join(', ')}
                              >
                                {clinicProviders.slice(0, 3).map((p) => (
                                  <span key={p.id} className={chipClass}>
                                    {p.first_name} {p.last_name}
                                  </span>
                                ))}
                                {clinicProviders.length > 3 && <span className={chipClass}>+{clinicProviders.length - 3}</span>}
                              </div>
                            )}
                          </td>
                          <td className={cn(tdClass, 'whitespace-nowrap')}>{clinic.payroll === 2 ? 'Twice a month' : 'Once a month'}</td>
                          <td className={cn(tdClass, 'whitespace-nowrap')}>
                            <div className="flex items-center gap-2">
                              {clinic.invoice_rate != null ? (
                                <span className="font-semibold">{(clinic.invoice_rate * 100).toFixed(2)}%</span>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                              {clinic.invoice_per_provider && <Pill tone="steel">Per provider</Pill>}
                            </div>
                          </td>
                          <td className={cn(tdClass, 'whitespace-nowrap text-slate-500')}>{formatDate(clinic.created_at)}</td>
                          <td className={cn(tdClass, 'pr-[22px]')}>
                            <div className="flex justify-end gap-0.5">
                              <IconButton
                                label="Edit"
                                onClick={() => {
                                  setEditingClinic(clinic)
                                  setShowClinicForm(true)
                                }}
                              >
                                <Edit size={16} />
                              </IconButton>
                              {variant === 'super_admin' && (
                                <IconButton
                                  label="Delete clinic"
                                  tone="danger"
                                  onClick={() => {
                                    setClinicToDelete(clinic)
                                    setShowDeleteClinicModal(true)
                                    setDeleteClinicPassword('')
                                    setDeleteClinicError('')
                                  }}
                                >
                                  <Trash2 size={16} />
                                </IconButton>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                    {clinics.length === 0 && (
                      <tr>
                        <td colSpan={7} className="px-6 py-10 text-center text-slate-500">
                          No clinics yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}

          {activeTab === 'export' && (
            <Panel>
              <PanelHeader
                title="Export Data"
                description="Download a spreadsheet (CSV) of any of these. Each file has today's date in its name."
              />
              <div className="grid gap-3 px-[22px] pb-[22px] md:grid-cols-2">
                {exportOptions.map((opt) => (
                  <div key={opt.key} className="flex items-start gap-3.5 rounded-[10px] border border-line p-4">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] bg-navy-50 text-navy-700">
                      <opt.icon size={18} />
                    </span>
                    <div>
                      <h3 className="text-[15px] font-semibold text-ink">{opt.title}</h3>
                      <p className="mb-3 mt-0.5 text-[13px] text-slate-600">{opt.text}</p>
                      <Button
                        disabled={exporting !== null}
                        onClick={() => void runExport(opt.key, opt.title, opt.run)}
                      >
                        {exporting === opt.key ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                        {exporting === opt.key ? 'Preparing…' : 'Download CSV'}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </Panel>
          )}

          {activeTab === 'audit-logs' && (
            <Panel>
              <PanelHeader
                title="Audit Logs"
                description="Who changed what, and when. The latest 100 changes are shown here."
                actions={
                  <Button
                    disabled={exporting !== null}
                    onClick={() => void runExport('audit-logs', 'Audit logs', exportAuditLogs)}
                  >
                    {exporting === 'audit-logs' ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
                    Export
                  </Button>
                }
              />
              <div className="overflow-x-auto border-t border-line">
                <table className={tableClass}>
                  <thead>
                    <tr>
                      <th className={cn(thClass, 'pl-[22px]')}>Date</th>
                      <th className={thClass}>User</th>
                      <th className={thClass}>Action</th>
                      <th className={thClass}>Table</th>
                      <th className={cn(thClass, 'pr-[22px]')}>Record</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.map((log) => {
                      const kind = AUDIT_ACTIONS[log.action] ?? { label: log.action, tone: 'gray' as const }
                      return (
                        <tr key={log.id}>
                          <td className={cn(tdClass, 'whitespace-nowrap pl-[22px] text-slate-500')}>{formatDateTime(log.created_at)}</td>
                          <td className={tdClass}>{auditUserLabel(log.user_id)}</td>
                          <td className={tdClass}>
                            <Pill tone={kind.tone}>{kind.label}</Pill>
                          </td>
                          <td className={tdClass}>
                            <code className="text-[13px]">{log.table_name}</code>
                          </td>
                          <td className={cn(tdClass, 'pr-[22px] font-mono text-xs text-slate-500')} title={log.record_id}>
                            {log.record_id.substring(0, 8)}…
                          </td>
                        </tr>
                      )
                    })}
                    {auditLogs.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-6 py-10 text-center text-slate-500">
                          No changes recorded yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}

          {activeTab === 'change-password' && variant === 'super_admin' && (
            <Panel>
              <PanelHeader
                title="Change Password"
                description="Set a new password for a user. They are signed out on all their devices."
              />
              <form onSubmit={handleChangePassword} className="max-w-[560px] space-y-3.5 px-[22px] pb-[22px]">
                <Callout icon={<Mail size={16} />}>
                  Sending the user a link from <b>User Management</b> is safer: then only they know their password.
                </Callout>
                <Field label="User" htmlFor="change-password-user">
                  <select
                    id="change-password-user"
                    value={changePasswordUserId}
                    onChange={(e) => setChangePasswordUserId(e.target.value)}
                    className={cn(inputClass, 'cursor-pointer')}
                    required
                  >
                    <option value="">Select a user…</option>
                    {changePasswordUserList.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.full_name?.trim() || u.email || u.id}
                        {u.email ? ` (${u.email})` : ''}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="New password" htmlFor="new-password">
                  <PasswordInput
                    id="new-password"
                    value={changePasswordNew}
                    onChange={setChangePasswordNew}
                    shown={showNewPassword}
                    onToggle={() => setShowNewPassword((v) => !v)}
                    placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                  />
                </Field>
                <PasswordRuleList password={changePasswordNew} />
                <Field
                  label="Confirm new password"
                  htmlFor="confirm-password"
                  hint={
                    changePasswordConfirm && changePasswordConfirm !== changePasswordNew ? (
                      <span className="text-amber-700">Doesn&apos;t match the new password yet.</span>
                    ) : undefined
                  }
                >
                  <PasswordInput
                    id="confirm-password"
                    value={changePasswordConfirm}
                    onChange={setChangePasswordConfirm}
                    shown={showConfirmPassword}
                    onToggle={() => setShowConfirmPassword((v) => !v)}
                    placeholder="Type it again"
                  />
                </Field>
                {changePasswordError && (
                  <Callout tone="red" icon={<AlertCircle size={16} />}>
                    {changePasswordError}
                  </Callout>
                )}
                {changePasswordSuccess && (
                  <Callout tone="green" icon={<Check size={16} />}>
                    Password changed. That user has been signed out on all devices.
                  </Callout>
                )}
                <Button type="submit" variant="primary" disabled={changePasswordLoading}>
                  {changePasswordLoading ? <Loader2 size={16} className="animate-spin" /> : <Key size={16} />}
                  {changePasswordLoading ? 'Changing…' : 'Change password'}
                </Button>
              </form>
            </Panel>
          )}

          {activeTab === 'unlock' && variant === 'super_admin' && (
            <Panel>
              <PanelHeader title="Locked Sheets" description="Provider sheets that are locked for editing." />
              <div className="space-y-3 px-[22px] pb-[22px]">
                {lockedSheets.map((sheet) => (
                  <div key={sheet.id} className="flex items-center justify-between gap-4 rounded-[10px] border border-line p-4">
                    <div>
                      <p className="font-semibold text-ink">
                        Sheet for {sheet.month}/{sheet.year}
                      </p>
                      <p className="text-[13px] text-slate-600">Locked columns: {sheet.locked_columns.join(', ') || 'None'}</p>
                      <p className="mt-1 text-xs text-slate-500">Locked {formatDateTime(sheet.updated_at)}</p>
                    </div>
                    <Button onClick={() => askUnlockSheet(sheet)}>
                      <Unlock size={16} />
                      Unlock
                    </Button>
                  </div>
                ))}
                {lockedSheets.length === 0 && <p className="py-8 text-center text-sm text-slate-500">No locked sheets.</p>}
              </div>
            </Panel>
          )}

          {activeTab === 'month-close' && variant === 'admin' && (
            <div>
              <h2 className="mb-4 text-xl font-semibold text-white">Month Close & Locking</h2>
              <MonthCloseTab />
            </div>
          )}
        </>
      )}

      {showUserForm && (
        <UserFormModal
          user={editingUser}
          providers={providers}
          providerLevelsMap={providerLevelsMap}
          variant={variant}
          onClose={() => {
            setShowUserForm(false)
            setEditingUser(null)
          }}
          onSave={handleSaveUser}
        />
      )}

      {showBillingCodeForm && (
        <BillingCodeFormModal
          code={editingBillingCode}
          onClose={() => {
            setShowBillingCodeForm(false)
            setEditingBillingCode(null)
          }}
          onSave={handleSaveBillingCode}
        />
      )}

      {showClinicForm && (
        <ClinicFormModal
          clinic={editingClinic}
          onClose={() => {
            setShowClinicForm(false)
            setEditingClinic(null)
          }}
          onSave={handleSaveClinic}
        />
      )}

      {showAddClinicAddressModal && (
        <ClinicAddressModal
          clinics={clinics}
          onClose={() => setShowAddClinicAddressModal(false)}
          onSave={async () => {
            setShowAddClinicAddressModal(false)
            await fetchClinics()
          }}
        />
      )}

      {showAssignClinicModal && assignClinicUser && (
        <AssignClinicsModal
          user={assignClinicUser}
          clinics={clinics}
          clinicAddressesByClinic={clinicAddressesByClinic}
          onClose={() => {
            setShowAssignClinicModal(false)
            setAssignClinicUser(null)
          }}
          onSave={(clinicIds) => handleSaveAssignClinics(assignClinicUser, clinicIds)}
        />
      )}

      {showToggleActiveModal && userToToggleActive && (() => {
        const archiving = userToToggleActive.active !== false
        const close = () => {
          setShowToggleActiveModal(false)
          setUserToToggleActive(null)
          setToggleActivePassword('')
          setToggleActiveError('')
        }
        return (
          <Modal
            size="sm"
            title={archiving ? 'Archive user' : 'Restore user'}
            description={`${userToToggleActive.full_name || userToToggleActive.email} · ${userToToggleActive.email}`}
            onClose={close}
            busy={toggleActiveLoading}
            footer={
              <>
                <Button onClick={close} disabled={toggleActiveLoading}>
                  Cancel
                </Button>
                <Button type="submit" form="toggle-active-form" variant="primary" disabled={toggleActiveLoading}>
                  {toggleActiveLoading && <Loader2 size={16} className="animate-spin" />}
                  {archiving ? 'Archive' : 'Restore'}
                </Button>
              </>
            }
          >
            <form
              id="toggle-active-form"
              className="space-y-3.5"
              onSubmit={(e) => {
                e.preventDefault()
                void handleConfirmToggleActive()
              }}
            >
              {archiving ? (
                <Callout tone="amber" icon={<Archive size={16} />}>
                  They are signed out at once and can&apos;t sign in until restored. Their records stay.
                </Callout>
              ) : (
                <Callout icon={<ArchiveRestore size={16} />}>
                  They can sign in again. If they never chose a password, send them a sign-in link afterwards.
                </Callout>
              )}
              <ConfirmPasswordField
                id="toggle-active-password"
                value={toggleActivePassword}
                onChange={(v) => {
                  setToggleActivePassword(v)
                  setToggleActiveError('')
                }}
                disabled={toggleActiveLoading}
                error={toggleActiveError}
              />
            </form>
          </Modal>
        )
      })()}

      {showDeleteUserModal && userToDelete && (
        <Modal
          size="sm"
          title="Delete user permanently"
          description={`${userToDelete.full_name || userToDelete.email} · ${userToDelete.email}`}
          onClose={closeDeleteUserModal}
          busy={deleteUserLoading}
          footer={
            <>
              <Button onClick={closeDeleteUserModal} disabled={deleteUserLoading}>
                Cancel
              </Button>
              <Button type="submit" form="delete-user-form" variant="danger" disabled={deleteUserLoading}>
                {deleteUserLoading && <Loader2 size={16} className="animate-spin" />}
                Delete permanently
              </Button>
            </>
          }
        >
          <form
            id="delete-user-form"
            className="space-y-3.5"
            onSubmit={(e) => {
              e.preventDefault()
              void handleConfirmDeleteUser()
            }}
          >
            <Callout tone="red" icon={<Trash2 size={16} />}>
              This can&apos;t be undone. It removes their sign-in. Billing sheets stay; a provider&apos;s record is kept
              and marked inactive. To keep the account, archive it instead.
            </Callout>
            <ConfirmPasswordField
              id="delete-user-password"
              value={deleteUserPassword}
              onChange={(v) => {
                setDeleteUserPassword(v)
                setDeleteUserError('')
              }}
              disabled={deleteUserLoading}
              error={deleteUserError}
            />
          </form>
        </Modal>
      )}

      {showDeleteClinicModal && clinicToDelete && (() => {
        const close = () => {
          setShowDeleteClinicModal(false)
          setClinicToDelete(null)
          setDeleteClinicPassword('')
          setDeleteClinicError('')
        }
        return (
          <Modal
            size="sm"
            title="Delete clinic permanently"
            description={clinicToDelete.name}
            onClose={close}
            busy={deleteClinicLoading}
            footer={
              <>
                <Button onClick={close} disabled={deleteClinicLoading}>
                  Cancel
                </Button>
                <Button type="submit" form="delete-clinic-form" variant="danger" disabled={deleteClinicLoading}>
                  {deleteClinicLoading && <Loader2 size={16} className="animate-spin" />}
                  Delete clinic
                </Button>
              </>
            }
          >
            <form
              id="delete-clinic-form"
              className="space-y-3.5"
              onSubmit={(e) => {
                e.preventDefault()
                void handleConfirmDeleteClinic()
              }}
            >
              <Callout tone="red" icon={<Trash2 size={16} />}>
                This removes the clinic and all its related data (patients, providers, sheets and more). It can&apos;t be
                undone.
              </Callout>
              <ConfirmPasswordField
                id="delete-clinic-password"
                value={deleteClinicPassword}
                onChange={(v) => {
                  setDeleteClinicPassword(v)
                  setDeleteClinicError('')
                }}
                disabled={deleteClinicLoading}
                error={deleteClinicError}
              />
            </form>
          </Modal>
        )
      })()}

      {pendingConfirm && (
        <Modal
          size="sm"
          title={pendingConfirm.title}
          description={pendingConfirm.description}
          onClose={() => setPendingConfirm(null)}
          busy={confirmBusy}
          footer={
            <>
              <Button onClick={() => setPendingConfirm(null)} disabled={confirmBusy}>
                Cancel
              </Button>
              <Button
                variant={pendingConfirm.danger ? 'danger' : 'primary'}
                onClick={() => void runPendingConfirm()}
                disabled={confirmBusy}
                autoFocus
              >
                {confirmBusy && <Loader2 size={16} className="animate-spin" />}
                {pendingConfirm.confirmLabel}
              </Button>
            </>
          }
        >
          {pendingConfirm.body}
        </Modal>
      )}
    </div>
  )
}

// ---------- Page pieces ----------

const DEFAULT_HIGHLIGHT = '#eab308'
const ASSIGNABLE_ROLES: UserRole[] = ['provider', 'admin', 'billing_staff', 'office_staff']
const STATUS_FILTERS: [StatusFilter, string][] = [
  ['all', 'All'],
  ['active', 'Active'],
  ['archived', 'Archived'],
]
const AUDIT_ACTIONS: Record<string, { label: string; tone: PillTone }> = {
  INSERT: { label: 'Added', tone: 'green' },
  UPDATE: { label: 'Changed', tone: 'navy' },
  DELETE: { label: 'Deleted', tone: 'red' },
}
const tableClass =
  'w-full border-separate border-spacing-0 text-sm text-ink [&_tbody_tr:hover_td]:bg-[#FAFBFD] [&_tbody_tr:last-child_td]:border-b-0'
const thClass =
  'whitespace-nowrap border-b border-line bg-white px-3 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-600'
const tdClass = 'border-b border-line px-3 py-[11px] align-middle'
const chipClass =
  'max-w-[160px] truncate whitespace-nowrap rounded-md border border-line bg-slate-100 px-2 py-0.5 text-xs text-slate-600'

function PasswordInput({
  id,
  value,
  onChange,
  shown,
  onToggle,
  placeholder,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  shown: boolean
  onToggle: () => void
  placeholder?: string
}) {
  return (
    <div className="relative">
      <input
        id={id}
        type={shown ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(inputClass, 'pr-10')}
        placeholder={placeholder}
        required
        minLength={MIN_PASSWORD_LENGTH}
        autoComplete="new-password"
      />
      <button
        type="button"
        onClick={onToggle}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:text-ink"
        aria-label={shown ? 'Hide password' : 'Show password'}
      >
        {shown ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  )
}

/** The password rules. Length is ticked live; the server checks the rest when saving. */
function PasswordRuleList({ password }: { password: string }) {
  const [lengthRule, ...otherRules] = PASSWORD_RULES
  const longEnough = password.length >= MIN_PASSWORD_LENGTH
  return (
    <ul className="grid gap-1.5 text-[13px]">
      <li className={cn('flex items-center gap-2', longEnough ? 'text-green-700' : 'text-slate-600')}>
        <span
          className={cn(
            'grid h-[18px] w-[18px] place-items-center rounded-full',
            longEnough ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-400'
          )}
        >
          <Check size={12} />
        </span>
        {lengthRule}
      </li>
      {otherRules.map((rule) => (
        <li key={rule} className="flex items-center gap-2 text-slate-600">
          <span className="grid h-[18px] w-[18px] place-items-center rounded-full bg-slate-100 text-slate-400">
            <Check size={12} />
          </span>
          {rule}
        </li>
      ))}
    </ul>
  )
}

function ConfirmPasswordField({
  id,
  value,
  onChange,
  disabled,
  error,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  error?: string
}) {
  return (
    <Field label="Your password" htmlFor={id} hint={error ? <span className="text-crimson-600">{error}</span> : "To confirm it's you."}>
      <input
        id={id}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
        disabled={disabled}
        autoComplete="current-password"
        autoFocus
      />
    </Field>
  )
}

function UserFormModal({
  user,
  providers,
  providerLevelsMap,
  variant,
  onClose,
  onSave,
}: {
  user: User | null
  providers: Provider[]
  providerLevelsMap: Record<string, number>
  variant: Variant | null
  onSave: (data: Partial<User>, providerLevel?: number, providerCutPercent?: number, showVisitTypeColumn?: boolean, providerInvoiceRate?: number | null) => Promise<void>
  onClose: () => void
}) {
  const providersForUser = user?.role === 'provider' && user?.email ? providers.filter(p => p.email === user.email) : []
  const initialLevel = providersForUser.length > 0 ? (providerLevelsMap[providersForUser[0].id] ?? 1) : 1
  const initialCutPercent = providersForUser.length > 0 ? (providersForUser[0].provider_cut_percent ?? 0.7) : 0.7
  const initialShowVisitTypeColumn = providersForUser.length > 0 ? (providersForUser[0].show_visit_type_column ?? false) : false
  // Initial values for the provider's per-provider billing rate. `mode` mirrors the existing
  // "default vs custom" UX used for `provider_cut_percent` — when the provider has no override
  // we leave the input empty and treat them as "inheriting the clinic's rate". When an admin
  // ticks "Custom rate" the input is bound to the percentage value (5 -> 0.05 on save).
  const initialInvoiceRate = providersForUser.length > 0 ? providersForUser[0].invoice_rate ?? null : null
  const initialInvoiceRateMode: 'clinic' | 'custom' = initialInvoiceRate != null ? 'custom' : 'clinic'
  const initialInvoiceRatePctStr = initialInvoiceRate != null
    ? (Math.round(initialInvoiceRate * 10000) / 100).toFixed(2)
    : ''
  const parseFullName = (full: string) => {
    const trimmed = (full || '').trim()
    const spaceIdx = trimmed.indexOf(' ')
    return {
      first_name: spaceIdx > 0 ? trimmed.slice(0, spaceIdx) : trimmed,
      last_name: spaceIdx > 0 ? trimmed.slice(spaceIdx + 1).trim() : '',
    }
  }
  const initialName = parseFullName(user?.full_name || '')
  const initialNpi = user?.role === 'provider' && providersForUser.length > 0 ? (providersForUser[0].npi ?? '') : ''
  const [formData, setFormData] = useState({
    email: user?.email || '',
    first_name: initialName.first_name,
    last_name: initialName.last_name,
    role: user?.role || 'provider',
    clinic_ids: user?.clinic_ids || [],
    highlight_color: user?.highlight_color || (user?.role === 'super_admin' ? '#2d7e83' : '#eab308'),
    provider_level: initialLevel as 1 | 2,
    // Typed as a percent (70); stored as a decimal (0.7).
    provider_cut_pct: String(Math.round(initialCutPercent * 10000) / 100),
    show_visit_type_column: initialShowVisitTypeColumn,
    invoice_rate_mode: initialInvoiceRateMode,
    invoice_rate_pct: initialInvoiceRatePctStr,
    hourly_pay: user?.hourly_pay ?? '',
    npi: initialNpi,
  })
  // Add-User save can take a few seconds while the server saves the account and sends the email.
  // Track an `isSaving` flag so the Save button can show a spinner and Cancel can be disabled to
  // prevent double-submit.
  const [isSaving, setIsSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSaving) return
    setFormError('')
    const { provider_level, provider_cut_pct, show_visit_type_column, invoice_rate_mode, invoice_rate_pct, hourly_pay, first_name, last_name, npi, ...rest } = formData
    if (!user && !rest.email.trim()) {
      setFormError('Enter an email address.')
      return
    }
    const cutPct = parseFloat(provider_cut_pct)
    if (formData.role === 'provider' && variant === 'super_admin' && !(Number.isFinite(cutPct) && cutPct >= 0 && cutPct <= 100)) {
      setFormError('Provider cut must be a number from 0 to 100.')
      return
    }
    const full_name = [first_name, last_name].map(s => (s || '').trim()).filter(Boolean).join(' ') || undefined
    const userData = {
      ...rest,
      full_name: full_name || null,
      hourly_pay: hourly_pay === '' || hourly_pay == null ? null : Number(hourly_pay),
      ...(formData.role === 'provider' && { npi: (npi || '').trim() || null }),
    }
    // Resolve the per-provider billing rate. "clinic" mode -> null (clear the override).
    // "custom" mode + a valid % -> decimal rate. Invalid input -> null (treat as inherit).
    let providerInvoiceRate: number | null | undefined
    if (formData.role === 'provider') {
      if (invoice_rate_mode === 'custom') {
        const pct = parseFloat(invoice_rate_pct)
        providerInvoiceRate =
          Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct / 100 : null
      } else {
        providerInvoiceRate = null
      }
    }
    setIsSaving(true)
    try {
      await onSave(
        userData,
        formData.role === 'provider' ? provider_level : undefined,
        formData.role === 'provider' ? cutPct / 100 : undefined,
        formData.role === 'provider' ? show_visit_type_column : undefined,
        providerInvoiceRate
      )
    } finally {
      setIsSaving(false)
    }
  }

  const isProvider = formData.role === 'provider'
  // A role that the form doesn't offer (e.g. a view-only role) still shows correctly when editing.
  const roleOptions: UserRole[] = ['admin', 'billing_staff', 'provider', 'office_staff']
  if (user && !roleOptions.includes(user.role)) roleOptions.unshift(user.role)

  return (
    <Modal
      title={user ? `Edit ${user.full_name || user.email}` : 'Add user'}
      description={user ? user.email : "They'll get an email with a link to choose their own password."}
      onClose={onClose}
      busy={isSaving}
      footer={
        <>
          <Button onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button type="submit" form="user-form" variant="primary" disabled={isSaving} className="min-w-[96px]">
            {isSaving && <Loader2 size={16} className="animate-spin" aria-hidden />}
            {isSaving ? 'Saving…' : user ? 'Save changes' : 'Add user and send link'}
          </Button>
        </>
      }
    >
      <form id="user-form" onSubmit={handleSubmit} className="grid grid-cols-2 gap-x-3.5 gap-y-3.5">
        <Field label="Email address" htmlFor="user-email" className="col-span-2">
          <input
            id="user-email"
            type="email"
            value={formData.email}
            onChange={(e) => setFormData({ ...formData, email: e.target.value })}
            placeholder="name@clinic.com"
            className={inputClass}
            autoFocus={!user}
          />
        </Field>
        <Field label="First name" htmlFor="user-first">
          <input
            id="user-first"
            type="text"
            value={formData.first_name}
            onChange={(e) => setFormData({ ...formData, first_name: e.target.value })}
            className={inputClass}
          />
        </Field>
        <Field label="Last name" htmlFor="user-last">
          <input
            id="user-last"
            type="text"
            value={formData.last_name}
            onChange={(e) => setFormData({ ...formData, last_name: e.target.value })}
            className={inputClass}
          />
        </Field>
        <Field label="Role" htmlFor="user-role">
          <select
            id="user-role"
            value={formData.role}
            onChange={(e) => setFormData({ ...formData, role: e.target.value as UserRole })}
            className={cn(inputClass, 'cursor-pointer')}
          >
            {roleOptions.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Hourly pay" htmlFor="user-pay" hint="Applied to timecard entries.">
          <input
            id="user-pay"
            type="number"
            min={0}
            step={0.01}
            placeholder="e.g. 25.00"
            value={formData.hourly_pay === '' ? '' : formData.hourly_pay}
            onChange={(e) => setFormData({ ...formData, hourly_pay: e.target.value === '' ? '' : (parseFloat(e.target.value) || 0) })}
            className={inputClass}
          />
        </Field>

        {isProvider && (
          <Field label="NPI" htmlFor="user-npi" className="col-span-2">
            <input
              id="user-npi"
              type="text"
              value={formData.npi}
              onChange={(e) => setFormData({ ...formData, npi: e.target.value })}
              placeholder="National Provider Identifier"
              className={inputClass}
            />
          </Field>
        )}

        {variant === 'super_admin' && isProvider && (
          <>
            <Field label="Provider level" htmlFor="user-level">
              <select
                id="user-level"
                value={formData.provider_level}
                onChange={(e) => setFormData({ ...formData, provider_level: Number(e.target.value) as 1 | 2 })}
                className={cn(inputClass, 'cursor-pointer')}
              >
                <option value={1}>Partial</option>
                <option value={2}>Full</option>
              </select>
            </Field>
            <Field label="Provider cut" htmlFor="user-cut" hint="Provider cut = total payments × this. Usually 70%.">
              <div className="relative">
                <input
                  id="user-cut"
                  type="number"
                  min={0}
                  max={100}
                  step={0.01}
                  value={formData.provider_cut_pct}
                  onChange={(e) => setFormData({ ...formData, provider_cut_pct: e.target.value })}
                  className={cn(inputClass, 'pr-8')}
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-slate-500">%</span>
              </div>
            </Field>
            <Field
              label="Billing rate"
              className="col-span-2"
              hint={'Used only when the clinic has "Bill each provider at their own rate" turned on. Otherwise everyone uses the clinic rate.'}
            >
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-ink">
                  <input
                    type="radio"
                    name="invoice_rate_mode"
                    value="clinic"
                    checked={formData.invoice_rate_mode === 'clinic'}
                    onChange={() => setFormData({ ...formData, invoice_rate_mode: 'clinic' })}
                    className="h-4 w-4 border-line-strong text-navy-600 focus:ring-navy-600/30"
                  />
                  Use the clinic&apos;s rate
                </label>
                <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-ink">
                  <input
                    type="radio"
                    name="invoice_rate_mode"
                    value="custom"
                    checked={formData.invoice_rate_mode === 'custom'}
                    onChange={() => setFormData({ ...formData, invoice_rate_mode: 'custom' })}
                    className="h-4 w-4 border-line-strong text-navy-600 focus:ring-navy-600/30"
                  />
                  Custom rate
                </label>
                <div className="relative w-32">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={0.01}
                    value={formData.invoice_rate_pct}
                    onChange={(e) => setFormData({ ...formData, invoice_rate_pct: e.target.value })}
                    disabled={formData.invoice_rate_mode !== 'custom'}
                    placeholder="e.g. 5"
                    aria-label="Custom billing rate in percent"
                    className={cn(inputClass, 'pr-8')}
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-slate-500">%</span>
                </div>
              </div>
            </Field>
            <div className="col-span-2 flex items-start gap-2.5">
              <Switch
                checked={formData.show_visit_type_column}
                onChange={(next) => setFormData({ ...formData, show_visit_type_column: next })}
                label="Show the Visit Type column on their sheet"
              />
              <div className="text-sm">
                <div className="font-semibold text-ink">Show the Visit Type column on their sheet</div>
                <div className="text-xs text-slate-500">An extra column to mark each visit as In-person or Telehealth.</div>
              </div>
            </div>
          </>
        )}

        {variant === 'super_admin' && (
          <Field
            label="Highlight color"
            htmlFor="user-color"
            className="col-span-2"
            hint="Shown as the ring around their initials and used for their highlight in Matrix."
          >
            <div className="flex items-center gap-2">
              <input
                id="user-color"
                type="color"
                value={formData.highlight_color}
                onChange={(e) => setFormData({ ...formData, highlight_color: e.target.value })}
                className="h-9 w-14 cursor-pointer rounded-[7px] border border-line-strong bg-white p-1"
              />
              <span className="font-mono text-sm text-slate-600">{formData.highlight_color.toUpperCase()}</span>
            </div>
          </Field>
        )}

        {!user && (
          <Callout icon={<Mail size={16} />} className="col-span-2">
            We&apos;ll email this address a link to choose a password. It works once and expires in 3 days.
          </Callout>
        )}
        {formError && (
          <Callout tone="red" icon={<AlertCircle size={16} />} className="col-span-2">
            {formError}
          </Callout>
        )}
      </form>
    </Modal>
  )
}

function BillingCodeFormModal({
  code,
  onClose,
  onSave,
}: {
  code: BillingCode | null
  onSave: (data: Partial<BillingCode>) => Promise<void>
  onClose: () => void
}) {
  const [formData, setFormData] = useState({
    code: code?.code || '',
    description: code?.description || '',
    color: code?.color || '#3b82f6',
    text_color: code?.text_color ?? '#000000',
  })

  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    if (!formData.code.trim()) {
      setFormError('Enter the code.')
      return
    }
    setSaving(true)
    try {
      await onSave(formData)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      size="sm"
      title={code ? `Edit ${code.code}` : 'Add billing code'}
      description="Billing sheets show this code in these colors."
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="billing-code-form" variant="primary" disabled={saving}>
            {saving && <Loader2 size={16} className="animate-spin" />}
            {code ? 'Save changes' : 'Add code'}
          </Button>
        </>
      }
    >
      <form id="billing-code-form" onSubmit={handleSubmit} className="space-y-3.5">
        <Field label="Code" htmlFor="code-code">
          <input
            id="code-code"
            type="text"
            required
            value={formData.code}
            onChange={(e) => setFormData({ ...formData, code: e.target.value })}
            className={cn(inputClass, 'font-mono')}
            placeholder="e.g. 99213"
            autoFocus
          />
        </Field>
        <Field label="Description" htmlFor="code-description">
          <input
            id="code-description"
            type="text"
            value={formData.description}
            onChange={(e) => setFormData({ ...formData, description: e.target.value })}
            className={inputClass}
            placeholder="e.g. Office visit"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3.5">
          <Field label="Background" htmlFor="code-color">
            <input
              id="code-color"
              type="color"
              value={formData.color}
              onChange={(e) => setFormData({ ...formData, color: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-[7px] border border-line-strong bg-white p-1"
            />
          </Field>
          <Field label="Text" htmlFor="code-text-color">
            <input
              id="code-text-color"
              type="color"
              value={formData.text_color}
              onChange={(e) => setFormData({ ...formData, text_color: e.target.value })}
              className="h-9 w-full cursor-pointer rounded-[7px] border border-line-strong bg-white p-1"
            />
          </Field>
        </div>
        <div>
          <div className="mb-1.5 text-[13px] font-semibold text-ink">Preview</div>
          <div
            className="flex h-11 items-center rounded-[7px] border border-line px-3.5 font-mono text-base font-bold"
            style={{ backgroundColor: formData.color, color: formData.text_color }}
          >
            {formData.code || 'CODE'}
          </div>
        </div>
        {formError && (
          <Callout tone="red" icon={<AlertCircle size={16} />}>
            {formError}
          </Callout>
        )}
      </form>
    </Modal>
  )
}

function ClinicFormModal({
  clinic,
  onClose,
  onSave,
}: {
  clinic: Clinic | null
  onSave: (data: Partial<Clinic>) => Promise<void>
  onClose: () => void
}) {
  const [formData, setFormData] = useState({
    name: clinic?.name ?? '',
    phone: clinic?.phone ?? '',
    fax: clinic?.fax ?? '',
    npi: clinic?.npi ?? '',
    ein: clinic?.ein ?? '',
    payroll: (clinic?.payroll ?? 1) as 1 | 2,
    invoice_rate: clinic?.invoice_rate != null ? (Math.round(clinic.invoice_rate * 10000) / 100).toFixed(2) : '',
    invoice_per_provider: Boolean(clinic?.invoice_per_provider),
    show_copay_coinsurance_columns: clinic?.show_copay_coinsurance_columns ?? true,
    paystub_logo_url: clinic?.paystub_logo_url ?? '',
    paystub_accent_color: clinic?.paystub_accent_color ?? '',
  })
  /** True while the parent's onSave promise is in flight. Disables the Save button + Cancel and
   *  swaps the label to "Saving…" so the user knows the request is in progress (especially with
   *  large logo data URLs the upsert can take 1–2 s). */
  const [saving, setSaving] = useState(false)

  const [formError, setFormError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    setFormError('')
    if (!formData.name.trim()) {
      setFormError('Enter the clinic name.')
      return
    }
    const rateNum = formData.invoice_rate.trim() ? parseFloat(formData.invoice_rate) : null
    // Normalize accent color: must be #rrggbb (6 hex digits) or empty/NULL. Strip "#" then re-add
    // to canonicalize. Anything malformed → store NULL so the PDF falls back to the default.
    const rawAccent = formData.paystub_accent_color.trim().replace(/^#/, '')
    const accentToSave = /^[0-9a-fA-F]{6}$/.test(rawAccent) ? `#${rawAccent.toLowerCase()}` : null
    setSaving(true)
    try {
      await onSave({
        name: formData.name.trim(),
        phone: formData.phone.trim() || null,
        fax: formData.fax.trim() || null,
        npi: formData.npi.trim() || null,
        ein: formData.ein.trim() || null,
        payroll: formData.payroll,
        invoice_rate: rateNum != null && Number.isFinite(rateNum) ? rateNum / 100 : null,
        invoice_per_provider: formData.invoice_per_provider,
        show_copay_coinsurance_columns: formData.show_copay_coinsurance_columns,
        paystub_logo_url: formData.paystub_logo_url.trim() || null,
        paystub_accent_color: accentToSave,
      })
      onClose()
    } catch (err) {
      // Keep the form open with the message so the user can correct and retry.
      console.error('[ClinicForm] save failed:', err)
      setFormError('Could not save the clinic. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const handleLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // Reset the input so the same file can be re-selected after a Remove.
    e.target.value = ''
    if (!file) return
    setFormError('')
    // 2 MB raw → ~2.7 MB base64; well within DB row budget for one column.
    const MAX_BYTES = 2 * 1024 * 1024
    if (file.size > MAX_BYTES) {
      setFormError(`That logo is ${(file.size / 1024 / 1024).toFixed(1)} MB. Please choose an image under 2 MB.`)
      return
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
      })
      // Auto-downscale images wider than 600px so the stored data URL stays
      // small — the paystub renders the logo at ~40mm wide, so bigger source
      // pixels just bloat the DB row without improving print quality.
      const img = new Image()
      const downscaled: string = await new Promise((resolve) => {
        img.onload = () => {
          const maxW = 600
          if (img.width <= maxW) {
            resolve(dataUrl)
            return
          }
          const scale = maxW / img.width
          const canvas = document.createElement('canvas')
          canvas.width = Math.round(img.width * scale)
          canvas.height = Math.round(img.height * scale)
          const ctx = canvas.getContext('2d')
          if (!ctx) { resolve(dataUrl); return }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
          // PNG preserves transparency; JPEG would flatten alpha to black.
          resolve(canvas.toDataURL('image/png'))
        }
        img.onerror = () => resolve(dataUrl)
        img.src = dataUrl
      })
      setFormData((f) => ({ ...f, paystub_logo_url: downscaled }))
    } catch (err) {
      console.error('[ClinicForm] failed to read logo file:', err)
      setFormError('Could not read that image file. Try a different one.')
    }
  }

  const accentValid = /^#[0-9a-fA-F]{6}$/.test(formData.paystub_accent_color)

  return (
    <Modal
      size="lg"
      title={clinic ? `Edit ${clinic.name}` : 'Add clinic'}
      description="Use “Add clinic address” on the clinic list to manage up to 6 address lines."
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="clinic-form" variant="primary" disabled={saving}>
            {saving && <Loader2 size={16} className="animate-spin" aria-hidden />}
            {saving ? 'Saving…' : clinic ? 'Save changes' : 'Add clinic'}
          </Button>
        </>
      }
    >
      <form id="clinic-form" onSubmit={handleSubmit} className="space-y-5">
        <section className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
          <Field label="Name" htmlFor="clinic-name" className="md:col-span-2">
            <input
              id="clinic-name"
              type="text"
              required
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className={inputClass}
              autoFocus={!clinic}
            />
          </Field>
          <Field label="Phone" htmlFor="clinic-phone">
            <input id="clinic-phone" type="text" value={formData.phone} onChange={(e) => setFormData({ ...formData, phone: e.target.value })} className={inputClass} />
          </Field>
          <Field label="Fax" htmlFor="clinic-fax">
            <input id="clinic-fax" type="text" value={formData.fax} onChange={(e) => setFormData({ ...formData, fax: e.target.value })} className={inputClass} />
          </Field>
          <Field label="NPI" htmlFor="clinic-npi">
            <input id="clinic-npi" type="text" value={formData.npi} onChange={(e) => setFormData({ ...formData, npi: e.target.value })} className={inputClass} placeholder="National Provider Identifier" />
          </Field>
          <Field label="EIN" htmlFor="clinic-ein">
            <input id="clinic-ein" type="text" value={formData.ein} onChange={(e) => setFormData({ ...formData, ein: e.target.value })} className={inputClass} placeholder="Employer Identification Number" />
          </Field>
        </section>

        <section className="space-y-3.5 border-t border-line pt-4">
          <h4 className="text-sm font-semibold text-ink">Payroll and billing</h4>
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            <Field label="Payroll" htmlFor="clinic-payroll" hint="Twice a month gives two pay periods: 24-item date lists and separate AR / Provider Pay tables.">
              <select
                id="clinic-payroll"
                value={formData.payroll}
                onChange={(e) => setFormData({ ...formData, payroll: Number(e.target.value) as 1 | 2 })}
                className={cn(inputClass, 'cursor-pointer')}
              >
                <option value={1}>Once a month</option>
                <option value={2}>Twice a month</option>
              </select>
            </Field>
            <Field label="Invoice rate" htmlFor="clinic-rate" hint="Invoice total = (insurance + patient + AR) × this rate. Leave empty for none.">
              <div className="relative">
                <input
                  id="clinic-rate"
                  type="number"
                  min={0}
                  max={100}
                  step={0.01}
                  value={formData.invoice_rate}
                  onChange={(e) => setFormData({ ...formData, invoice_rate: e.target.value })}
                  className={cn(inputClass, 'pr-8')}
                  placeholder="e.g. 5"
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-slate-500">%</span>
              </div>
            </Field>
          </div>
          <SwitchRow
            checked={formData.invoice_per_provider}
            onChange={(next) => setFormData({ ...formData, invoice_per_provider: next })}
            title="Bill each provider at their own rate"
            text="The monthly invoice splits the subtotal by provider and uses each one's own rate, set in User Management. Providers without one use the clinic rate above."
          />
          <SwitchRow
            checked={formData.show_copay_coinsurance_columns}
            onChange={(next) => setFormData({ ...formData, show_copay_coinsurance_columns: next })}
            title="Show the Co-pay and Co-Ins columns on billing sheets"
            text="When off, both columns are hidden for this clinic. The patients' values are kept."
          />
        </section>

        <section className="space-y-3.5 border-t border-line pt-4">
          <h4 className="text-sm font-semibold text-ink">Paystub branding</h4>
          <div className="flex items-start gap-4">
            {formData.paystub_logo_url ? (
              <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-[10px] border border-line bg-slate-50">
                <img src={formData.paystub_logo_url} alt="Clinic logo preview" className="max-h-full max-w-full object-contain" />
              </div>
            ) : (
              <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-line-strong bg-slate-50 px-2 text-center text-xs text-slate-400">
                No logo
              </div>
            )}
            <div className="flex flex-1 flex-col gap-2">
              <div className="flex items-center gap-2">
                <label className={buttonClass('secondary', 'cursor-pointer')}>
                  <Upload size={16} />
                  Upload logo
                  <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="sr-only" onChange={(e) => void handleLogoFile(e)} />
                </label>
                {formData.paystub_logo_url && (
                  <Button variant="ghost" onClick={() => setFormData((f) => ({ ...f, paystub_logo_url: '' }))}>
                    Remove
                  </Button>
                )}
              </div>
              <p className="text-xs text-slate-500">
                PNG, JPG, GIF or WebP up to 2 MB, shown top-left on this clinic&apos;s paystubs. With no logo, paystubs
                have none: the American Medical Billing logo is never used.
              </p>
            </div>
          </div>
          <Field label="Accent color" htmlFor="clinic-accent" hint="Used for the provider-name and Direct Deposit bands. Empty means the light blue default.">
            <div className="flex max-w-[360px] items-center gap-2">
              <input
                type="color"
                value={accentValid ? formData.paystub_accent_color : '#add8e6'}
                onChange={(e) => setFormData({ ...formData, paystub_accent_color: e.target.value })}
                className="h-9 w-12 shrink-0 cursor-pointer rounded-[7px] border border-line-strong bg-white p-1"
                aria-label="Pick accent color"
              />
              <input
                id="clinic-accent"
                type="text"
                placeholder="#add8e6"
                value={formData.paystub_accent_color}
                onChange={(e) => setFormData({ ...formData, paystub_accent_color: e.target.value })}
                className={cn(inputClass, 'font-mono')}
                maxLength={7}
              />
              {formData.paystub_accent_color.trim() !== '' && (
                <Button variant="ghost" onClick={() => setFormData({ ...formData, paystub_accent_color: '' })}>
                  Clear
                </Button>
              )}
            </div>
          </Field>
        </section>

        {formError && (
          <Callout tone="red" icon={<AlertCircle size={16} />}>
            {formError}
          </Callout>
        )}
      </form>
    </Modal>
  )
}

function SwitchRow({
  checked,
  onChange,
  title,
  text,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  title: string
  text: string
}) {
  return (
    <div className="flex items-start gap-2.5">
      <Switch checked={checked} onChange={onChange} label={title} />
      <div className="text-sm">
        <div className="font-semibold text-ink">{title}</div>
        <div className="text-xs text-slate-500">{text}</div>
      </div>
    </div>
  )
}

function ClinicAddressModal({
  clinics,
  onClose,
  onSave,
}: {
  clinics: Clinic[]
  onClose: () => void
  onSave: () => Promise<void>
}) {
  const [selectedClinicId, setSelectedClinicId] = useState<string>('')
  const [addresses, setAddresses] = useState<string[]>(() => Array(6).fill(''))
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    if (!selectedClinicId) {
      setAddresses(Array(6).fill(''))
      setLoadError(null)
      return
    }
    let cancelled = false
    setLoadError(null)
    setLoading(true)
    apiClient
      .from('clinic_addresses')
      .select('line_index, address')
      .eq('clinic_id', selectedClinicId)
      .order('line_index')
      .then(({ data, error }) => {
        if (cancelled) return
        setLoading(false)
        if (error) {
          setLoadError(error.message)
          return
        }
        const next = Array(6).fill('')
        ;(data as { line_index: number; address: string | null }[] | null)?.forEach((row) => {
          const i = row.line_index - 1
          if (i >= 0 && i < 6) next[i] = row.address ?? ''
        })
        setAddresses(next)
      })
    return () => { cancelled = true }
  }, [selectedClinicId])

  const [saveError, setSaveError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedClinicId.trim()) {
      setSaveError('Choose a clinic first.')
      return
    }
    setSaveError('')
    setSaving(true)
    try {
      for (let i = 0; i < 6; i++) {
        const lineIndex = i + 1
        const address = addresses[i]?.trim() ?? null
        const { error } = await apiClient
          .from('clinic_addresses')
          .upsert(
            {
              clinic_id: selectedClinicId,
              line_index: lineIndex,
              address: address || null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'clinic_id,line_index' }
          )
        if (error) throw error
      }
      await onSave()
      onClose()
    } catch (err: unknown) {
      console.error(err)
      setSaveError(err instanceof Error ? err.message : 'Could not save the addresses. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Clinic addresses"
      description="Up to 6 address lines per clinic. The first line shows in the clinic list."
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="clinic-address-form" variant="primary" disabled={saving || !selectedClinicId}>
            {saving && <Loader2 size={16} className="animate-spin" />}
            {saving ? 'Saving…' : 'Save addresses'}
          </Button>
        </>
      }
    >
      <form id="clinic-address-form" onSubmit={handleSubmit} className="space-y-3.5">
        <Field label="Clinic" htmlFor="address-clinic">
          <select
            id="address-clinic"
            value={selectedClinicId}
            onChange={(e) => setSelectedClinicId(e.target.value)}
            className={cn(inputClass, 'cursor-pointer')}
            autoFocus
          >
            <option value="">Choose a clinic…</option>
            {clinics.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>

        {loading && (
          <p className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 size={14} className="animate-spin" />
            Loading addresses…
          </p>
        )}
        {loadError && (
          <Callout tone="red" icon={<AlertCircle size={16} />}>
            {loadError}
          </Callout>
        )}

        <div className="grid gap-2.5">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="flex items-center gap-3">
              <label htmlFor={`address-line-${n}`} className="w-14 shrink-0 text-[13px] font-semibold text-slate-600">
                Line {n}
              </label>
              <input
                id={`address-line-${n}`}
                type="text"
                value={addresses[n - 1] ?? ''}
                onChange={(e) => {
                  const next = [...addresses]
                  next[n - 1] = e.target.value
                  setAddresses(next)
                }}
                disabled={!selectedClinicId || loading}
                className={inputClass}
                placeholder={n === 1 ? 'e.g. 100 Main Street, Springfield' : undefined}
              />
            </div>
          ))}
        </div>

        {saveError && (
          <Callout tone="red" icon={<AlertCircle size={16} />}>
            {saveError}
          </Callout>
        )}
      </form>
    </Modal>
  )
}

function AssignClinicsModal({
  user,
  clinics,
  clinicAddressesByClinic = {},
  onClose,
  onSave,
}: {
  user: User
  clinics: Clinic[]
  clinicAddressesByClinic?: Record<string, string[]>
  onClose: () => void
  onSave: (clinicIds: string[]) => Promise<void>
}) {
  const [selectedClinicIds, setSelectedClinicIds] = useState<Set<string>>(
    () => new Set(user.clinic_ids || [])
  )
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)

  const isOfficeStaff = user.role === 'office_staff'

  const toggleClinic = (clinicId: string) => {
    setNotice('')
    const next = new Set(selectedClinicIds)
    if (next.has(clinicId)) {
      next.delete(clinicId)
    } else if (isOfficeStaff && next.size >= 1) {
      setNotice('Office staff can have only one clinic. Untick the current one first.')
      return
    } else {
      next.add(clinicId)
    }
    setSelectedClinicIds(next)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving) return
    if (isOfficeStaff && selectedClinicIds.size > 1) {
      setNotice('Office staff can have only one clinic. Please choose one.')
      return
    }
    setSaving(true)
    try {
      await onSave(Array.from(selectedClinicIds))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Assign clinics"
      description={`${user.full_name || user.email} · ${ROLE_LABELS[user.role] ?? user.role}`}
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="assign-clinics-form" variant="primary" disabled={saving}>
            {saving && <Loader2 size={16} className="animate-spin" />}
            Save
          </Button>
        </>
      }
    >
      <form id="assign-clinics-form" onSubmit={handleSubmit} className="space-y-3.5">
        <Callout tone={isOfficeStaff ? 'amber' : 'navy'}>
          {isOfficeStaff
            ? 'Office staff can have only one clinic.'
            : 'Choose every clinic this person works with.'}
        </Callout>
        <div className="grid gap-2">
          {clinics.map((clinic) => {
            const checked = selectedClinicIds.has(clinic.id)
            const address = clinicAddressesByClinic[clinic.id]?.[0]?.trim()
            return (
              <label
                key={clinic.id}
                className={cn(
                  'flex cursor-pointer items-center gap-3 rounded-[10px] border p-3 transition-colors',
                  checked ? 'border-navy-600 bg-navy-50' : 'border-line hover:bg-slate-50'
                )}
              >
                <input type="checkbox" checked={checked} onChange={() => toggleClinic(clinic.id)} className={checkboxClass} />
                <span className="min-w-0">
                  <span className="block font-semibold text-ink">{clinic.name}</span>
                  {address && <span className="block truncate text-[13px] text-slate-500">{address}</span>}
                </span>
              </label>
            )
          })}
          {clinics.length === 0 && <p className="text-sm text-slate-500">No clinics yet.</p>}
        </div>
        {notice && (
          <Callout tone="amber" icon={<AlertCircle size={16} />}>
            {notice}
          </Callout>
        )}
      </form>
    </Modal>
  )
}
