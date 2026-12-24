/**
 * Shared building blocks for the redesigned pages (Matrix brand colors, light cards).
 * Pages not yet redesigned keep their own styles; nothing here changes them.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { AlertCircle, Check, Info, X } from 'lucide-react'
import type { UserRole } from '@/types'
import { cn } from '@/lib/utils'

// ---------- Buttons ----------

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost'

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-navy-600 text-white hover:bg-navy-700',
  secondary: 'bg-white text-ink border-line-strong hover:bg-slate-100',
  danger: 'bg-crimson-600 text-white hover:bg-crimson-700',
  ghost: 'bg-transparent text-slate-600 hover:bg-slate-100 hover:text-ink',
}

export function buttonClass(variant: ButtonVariant = 'secondary', className?: string) {
  return cn(
    'inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-[7px] border border-transparent px-3.5 text-sm font-semibold transition-colors',
    'focus:outline-none focus-visible:ring-[3px] focus-visible:ring-navy-600/25 disabled:cursor-not-allowed disabled:opacity-60',
    BUTTON_VARIANTS[variant],
    className,
  )
}

export function Button({
  variant = 'secondary',
  className,
  type = 'button',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return <button type={type} className={buttonClass(variant, className)} {...rest} />
}

type IconTone = 'default' | 'warn' | 'danger' | 'ok'

const ICON_TONES: Record<IconTone, string> = {
  default: 'hover:bg-slate-100 hover:text-navy-700',
  warn: 'hover:bg-amber-50 hover:text-amber-700',
  danger: 'hover:bg-crimson-50 hover:text-crimson-600',
  ok: 'hover:bg-green-50 hover:text-green-700',
}

/** A square icon button with a tooltip; `label` is also its accessible name. */
export function IconButton({
  label,
  tone = 'default',
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tone?: IconTone }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        'group/icon relative inline-grid h-8 w-8 shrink-0 place-items-center rounded-[7px] text-slate-500 transition-colors',
        'focus:outline-none focus-visible:ring-[3px] focus-visible:ring-navy-600/25',
        ICON_TONES[tone],
        className,
      )}
      {...rest}
    >
      {children}
      <span className="pointer-events-none absolute bottom-full right-0 z-10 mb-1.5 hidden whitespace-nowrap rounded-md bg-navy-950 px-2 py-1 text-xs font-normal text-white group-hover/icon:block group-focus-visible/icon:block">
        {label}
      </span>
    </button>
  )
}

/** Holds an icon button's place so action icons line up from row to row. */
export function IconGap() {
  return <span className="inline-block h-8 w-8 shrink-0" aria-hidden />
}

// ---------- Form fields ----------

export const inputClass =
  'h-9 w-full rounded-[7px] border border-line-strong bg-white px-3 text-sm text-ink placeholder:text-slate-400 ' +
  'focus:border-navy-600 focus:outline-none focus:ring-[3px] focus:ring-navy-600/20 disabled:bg-slate-50 disabled:text-slate-400'

export const checkboxClass = 'h-4 w-4 rounded border-line-strong text-navy-600 focus:ring-navy-600/30'

export function Field({
  label,
  hint,
  htmlFor,
  className,
  children,
}: {
  label: ReactNode
  hint?: ReactNode
  htmlFor?: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="mb-1.5 block text-[13px] font-semibold text-ink">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  )
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-[22px] w-[38px] shrink-0 rounded-full transition-colors',
        'focus:outline-none focus-visible:ring-[3px] focus-visible:ring-navy-600/25 disabled:opacity-50',
        checked ? 'bg-navy-600' : 'bg-line-strong',
      )}
    >
      <span
        className={cn(
          'absolute left-[3px] top-[3px] h-4 w-4 rounded-full bg-white shadow transition-transform',
          checked && 'translate-x-4',
        )}
      />
    </button>
  )
}

// ---------- Cards and labels ----------

export function Panel({ className, children }: { className?: string; children: ReactNode }) {
  return <section className={cn('rounded-[10px] border border-line bg-white text-ink shadow-card', className)}>{children}</section>
}

export function PanelHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4 px-[22px] pb-4 pt-5">
      <div>
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-slate-600">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  )
}

export type PillTone = 'navy' | 'steel' | 'green' | 'amber' | 'red' | 'violet' | 'gray'

const PILL_TONES: Record<PillTone, string> = {
  navy: 'bg-navy-50 text-navy-700',
  steel: 'bg-steel-50 text-steel-700',
  green: 'bg-green-50 text-green-700',
  amber: 'bg-amber-50 text-amber-700',
  red: 'bg-crimson-50 text-crimson-700',
  violet: 'bg-violet-50 text-violet-700',
  gray: 'bg-slate-100 text-slate-600',
}

const PILL_OUTLINES: Record<PillTone, string> = {
  navy: 'ring-navy-200',
  steel: 'ring-steel-100',
  green: 'ring-green-200',
  amber: 'ring-amber-200',
  red: 'ring-crimson-100',
  violet: 'ring-violet-200',
  gray: 'ring-slate-300',
}

export function Pill({
  tone = 'gray',
  dot,
  outline,
  className,
  children,
}: {
  tone?: PillTone
  dot?: boolean
  /** White pill with a colored outline: used for the view-only roles. */
  outline?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-semibold',
        PILL_TONES[tone],
        outline && cn('bg-white ring-1 ring-inset', PILL_OUTLINES[tone]),
        className,
      )}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {children}
    </span>
  )
}

export const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super admin',
  admin: 'Admin',
  view_only_admin: 'View-only admin',
  billing_staff: 'Billing staff',
  view_only_billing: 'View-only billing',
  provider: 'Provider',
  office_staff: 'Office staff',
  official_staff: 'Official staff',
}

const ROLE_TONES: Record<UserRole, { tone: PillTone; outline?: boolean }> = {
  super_admin: { tone: 'steel' },
  admin: { tone: 'navy' },
  view_only_admin: { tone: 'navy', outline: true },
  billing_staff: { tone: 'violet' },
  view_only_billing: { tone: 'violet', outline: true },
  provider: { tone: 'green' },
  office_staff: { tone: 'amber' },
  official_staff: { tone: 'gray' },
}

export function RolePill({ role }: { role: UserRole }) {
  const style = ROLE_TONES[role] ?? { tone: 'gray' as const }
  return (
    <Pill tone={style.tone} outline={style.outline}>
      {ROLE_LABELS[role] ?? role}
    </Pill>
  )
}

export function initialsOf(name: string) {
  const parts = name.trim().split(/[\s@._-]+/).filter(Boolean)
  return parts.slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?'
}

/** `#rrggbb` → `rgba(...)` at the given strength; anything else falls back to a soft gray. */
function tint(hex: string, alpha: number) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return 'rgba(100,116,139,.15)'
  const n = parseInt(m[1], 16)
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${alpha})`
}

/** Round initials with a ring in the person's highlight color. */
export function Avatar({ name, color, className }: { name: string; color: string; className?: string }) {
  return (
    <span
      className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-full text-[13px] font-bold text-ink', className)}
      style={{ backgroundColor: tint(color, 0.18), boxShadow: `0 0 0 2px ${color}` }}
      aria-hidden
    >
      {initialsOf(name)}
    </span>
  )
}

type CalloutTone = 'navy' | 'amber' | 'red' | 'green'

const CALLOUT_TONES: Record<CalloutTone, string> = {
  navy: 'bg-navy-50 text-navy-800 border-navy-100',
  amber: 'bg-amber-50 text-amber-800 border-amber-100',
  red: 'bg-crimson-50 text-crimson-700 border-crimson-100',
  green: 'bg-green-50 text-green-800 border-green-100',
}

export function Callout({
  tone = 'navy',
  icon,
  className,
  children,
}: {
  tone?: CalloutTone
  icon?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn('flex gap-2.5 rounded-[7px] border px-3.5 py-3 text-[13px] leading-snug', CALLOUT_TONES[tone], className)}>
      <span className="mt-px shrink-0">{icon ?? <Info size={16} />}</span>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

// ---------- Pop-ups ----------

/**
 * A centered pop-up. Escape and the X close it unless `busy`; a click outside does not, so a
 * half-filled form isn't lost by accident.
 */
export function Modal({
  title,
  description,
  onClose,
  busy,
  size = 'md',
  footer,
  children,
}: {
  title: ReactNode
  description?: ReactNode
  onClose: () => void
  busy?: boolean
  size?: 'sm' | 'md' | 'lg'
  footer?: ReactNode
  children: ReactNode
}) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const busyRef = useRef(busy)
  busyRef.current = busy

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyRef.current) closeRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const width = size === 'sm' ? 'max-w-[440px]' : size === 'lg' ? 'max-w-3xl' : 'max-w-[580px]'
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-950/50 p-5 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        className={cn('flex max-h-[90vh] w-full flex-col rounded-[14px] bg-white text-ink shadow-pop', width)}
      >
        <div className="flex items-start justify-between gap-4 px-[22px] pb-1.5 pt-5">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold text-ink">{title}</h3>
            {description && <p className="mt-1 text-sm text-slate-600">{description}</p>}
          </div>
          <IconButton label="Close" onClick={onClose} disabled={busy}>
            <X size={18} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-[22px] pb-1.5 pt-3.5">{children}</div>
        {footer && <div className="flex justify-end gap-2 px-[22px] pb-5 pt-3.5">{footer}</div>}
      </div>
    </div>
  )
}

// ---------- Toasts ----------

type Toast = { id: number; text: string; tone: 'success' | 'error' }
type ShowToast = (text: string, tone?: Toast['tone']) => void

const ToastContext = createContext<ShowToast | null>(null)

/** Short messages at the bottom of the screen, in place of browser alert boxes. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(1)

  const show = useCallback<ShowToast>((text, tone = 'success') => {
    const id = nextId.current++
    setToasts((list) => [...list.slice(-2), { id, text, tone }])
    // Errors stay longer so there's time to read them.
    window.setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), tone === 'error' ? 7000 : 3500)
  }, [])

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="pointer-events-none fixed bottom-6 left-1/2 z-[60] flex -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : 'status'}
            className="pointer-events-auto flex max-w-[560px] items-center gap-2.5 rounded-[10px] bg-navy-950 px-4 py-3 text-sm text-white shadow-pop"
          >
            <span
              className={cn(
                'grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full',
                t.tone === 'error' ? 'bg-crimson-600' : 'bg-green-600',
              )}
            >
              {t.tone === 'error' ? <AlertCircle size={14} /> : <Check size={14} />}
            </span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ShowToast {
  const show = useContext(ToastContext)
  if (!show) throw new Error('useToast must be used inside <ToastProvider>')
  return show
}
