import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Eye, EyeOff, KeyRound, LogIn, Mail } from 'lucide-react'
import AuthShell, { AuthMessages, AuthSubmitButton, authInputClass, authLabelClass } from '@/components/AuthShell'
import { apiClient } from '@/lib/apiClient'
import type { InviteInfo } from '@/lib/nativeClient'
import { PASSWORD_RULES } from '@/lib/passwordRules'

/** The link's secret. It is after "#", so it never reaches the server's or a proxy's logs. */
const tokenFromAddress = () => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? ''

/** Opened from the emailed link: the person chooses a password and is signed in. */
export default function AcceptInvite() {
  const navigate = useNavigate()
  const [token] = useState(tokenFromAddress)
  const [invite, setInvite] = useState<InviteInfo | null>(null)
  const [checking, setChecking] = useState(true)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  // Takes the secret out of the address bar and browser history.
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname)
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { data, error: err } = token
        ? await apiClient.auth.checkInvite(token)
        : { data: null, error: { message: 'This link is incomplete. Open it again from the email.' } }
      if (cancelled) return
      setInvite(data)
      setError(err?.message ?? '')
      setChecking(false)
    })()
    return () => {
      cancelled = true
    }
  }, [token])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (password !== confirm) {
      setError('The password and confirmation do not match.')
      return
    }
    setError('')
    setLoading(true)
    const { error: err } = await apiClient.auth.acceptInvite({ token, newPassword: password })
    setLoading(false)
    if (err) {
      if (err.code === 'invalid_link') setInvite(null)
      setError(err.message)
      return
    }
    navigate('/dashboard', { replace: true })
  }

  if (checking) {
    return (
      <AuthShell>
        <div className="flex justify-center py-8">
          <div className="w-8 h-8 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
        </div>
      </AuthShell>
    )
  }

  if (!invite) {
    return (
      <AuthShell>
        <div className="space-y-6">
          <AuthMessages error={error || 'This link has expired or was already used.'} />
          <p className="text-center text-sm text-white/70">
            Already chose a password?{' '}
            <Link to="/login" className="font-medium text-primary-400 hover:text-primary-300 transition-colors">
              Sign in
            </Link>
          </p>
        </div>
      </AuthShell>
    )
  }

  return (
    <AuthShell>
      <form className="space-y-6 -mt-[3rem]" onSubmit={handleSubmit}>
        <div className="text-center text-white">
          <h1 className="text-xl font-semibold">
            {invite.hasPassword ? 'Choose a new password' : `Welcome${invite.fullName ? `, ${invite.fullName}` : ''}`}
          </h1>
          <p className="mt-1 text-sm text-white/70">
            {invite.hasPassword ? 'Your old password stops working once you save.' : 'Choose a password to finish setting up your account.'}
          </p>
        </div>
        <AuthMessages error={error} />
        <div className="space-y-4">
          <div>
            <label htmlFor="invite-email" className={authLabelClass}>
              <Mail size={16} />
              Email address
            </label>
            <input id="invite-email" type="email" autoComplete="username" readOnly className={`${authInputClass} opacity-80`} value={invite.email} />
          </div>
          <div>
            <label htmlFor="invite-password" className={authLabelClass}>
              <KeyRound size={16} />
              Password
            </label>
            <div className="relative">
              <input
                id="invite-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                autoFocus
                className={`${authInputClass} pr-11`}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded text-white/70 hover:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
              </button>
            </div>
          </div>
          <div>
            <label htmlFor="invite-confirm" className={authLabelClass}>
              <KeyRound size={16} />
              Confirm password
            </label>
            <input
              id="invite-confirm"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              className={authInputClass}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          <ul className="list-disc pl-5 text-xs text-white/70 space-y-1">
            {PASSWORD_RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </div>
        <AuthSubmitButton loading={loading} busy="Saving...">
          <LogIn size={18} />
          <span>Save password and sign in</span>
        </AuthSubmitButton>
      </form>
    </AuthShell>
  )
}
