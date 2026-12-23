import { useState, useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import AuthShell, {
  AuthMessages,
  AuthSubmitButton,
  authInputClass as inputClass,
  authLabelClass as labelClass,
  authLinkButtonClass as linkButtonClass,
} from '@/components/AuthShell'
import type { ApiError, SignInStep } from '@/lib/nativeClient'
import { PASSWORD_RULES } from '@/lib/passwordRules'
import { Mail, Lock, LogIn, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react'

/** Sign-in is: email and password → 6-digit code sent by email → a new password, only if the old one no longer meets the rules. */
type Stage =
  | { kind: 'password' }
  | { kind: 'code'; challengeId: string; emailHint: string }
  | { kind: 'change_password'; challengeId: string; reason: string }

export default function Login() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [stage, setStage] = useState<Stage>({ kind: 'password' })
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [resendIn, setResendIn] = useState(0)
  const { startSignIn, verifySignInCode, resendSignInCode, setNewPasswordAndSignIn } = useAuth()
  const navigate = useNavigate()

  // Explain why the person is back on this page.
  useEffect(() => {
    if (typeof sessionStorage === 'undefined') return
    if (sessionStorage.getItem('login_deactivated') === '1') {
      sessionStorage.removeItem('login_deactivated')
      setError('Your account has been deactivated. Please contact your administrator.')
    } else if (sessionStorage.getItem('login_session_ended') === '1') {
      sessionStorage.removeItem('login_session_ended')
      setNotice('You have been signed out. Please sign in again.')
    }
  }, [])

  // Links in invite emails from the old system carried a temporary password. Those no longer work.
  useEffect(() => {
    if (!searchParams.has('invite')) return
    const emailParam = searchParams.get('email')
    if (emailParam) setEmail(emailParam)
    setError('This sign-in link no longer works. Ask your administrator to send you a new one.')
    setSearchParams(
      (p) => {
        p.delete('invite')
        return p
      },
      { replace: true },
    )
  }, [searchParams, setSearchParams])

  // Counts down to when another code may be sent.
  useEffect(() => {
    if (resendIn <= 0) return
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [resendIn])

  const backToPassword = (message = '') => {
    setStage({ kind: 'password' })
    setCode('')
    setPassword('')
    setNewPassword('')
    setConfirmPassword('')
    setNotice('')
    setError(message)
  }

  /** Moves to the step the server asked for, or into the app when signed in. */
  const goTo = (step: SignInStep) => {
    setError('')
    if (step.step === 'done') {
      navigate('/dashboard')
    } else if (step.step === 'code') {
      setStage({ kind: 'code', challengeId: step.challengeId, emailHint: step.emailHint })
      setCode('')
      setResendIn(step.resendAfter)
      setNotice(`We sent a 6-digit code to ${step.emailHint}. It expires in ${Math.round(step.expiresIn / 60)} minutes.`)
    } else {
      setStage({ kind: 'change_password', challengeId: step.challengeId, reason: step.reason })
      setNotice('')
    }
  }

  const showError = (err: unknown) => {
    const e = err as ApiError
    // An expired or used-up sign-in starts again from the password.
    if (e?.code === 'restart') return backToPassword(e.message)
    let message = e?.message || 'Something went wrong. Please try again.'
    if (e?.attemptsLeft != null) message += ` ${e.attemptsLeft} ${e.attemptsLeft === 1 ? 'try' : 'tries'} left.`
    setError(message)
  }

  const run = async (action: () => Promise<void>) => {
    setError('')
    setLoading(true)
    try {
      await action()
    } catch (err) {
      showError(err)
    } finally {
      setLoading(false)
    }
  }

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    void run(async () => goTo(await startSignIn(email, password)))
  }

  const handleCodeSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (stage.kind !== 'code') return
    void run(async () => goTo(await verifySignInCode(stage.challengeId, code)))
  }

  const handleResend = () => {
    if (stage.kind !== 'code') return
    void run(async () => {
      try {
        const { resendAfter } = await resendSignInCode(stage.challengeId)
        setResendIn(resendAfter)
        setCode('')
        setNotice(`We sent a new code to ${stage.emailHint}. Earlier codes no longer work.`)
      } catch (err) {
        const e = err as ApiError
        if (e?.retryAfter) setResendIn(e.retryAfter)
        throw err
      }
    })
  }

  const handleNewPasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (stage.kind !== 'change_password') return
    if (newPassword !== confirmPassword) {
      setError('The new password and confirmation do not match.')
      return
    }
    void run(async () => goTo(await setNewPasswordAndSignIn(stage.challengeId, newPassword)))
  }

  const passwordToggle = (
    <button
      type="button"
      onClick={() => setShowPassword((v) => !v)}
      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded text-white/70 hover:text-white focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-0 focus:ring-offset-transparent"
      aria-label={showPassword ? 'Hide password' : 'Show password'}
    >
      {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
    </button>
  )

  const submitButton = (idle: React.ReactNode, busy: string) => (
    <AuthSubmitButton loading={loading} busy={busy}>
      {idle}
    </AuthSubmitButton>
  )

  const messages = <AuthMessages error={error} notice={notice} />

  return (
    <AuthShell>
      {stage.kind === 'password' && (
        <form className="space-y-6" onSubmit={handlePasswordSubmit}>
          {messages}
          <div className="space-y-4 -mt-[3rem]">
            <div>
              <label htmlFor="email-address" className={labelClass}>
                <Mail size={16} />
                Email address
              </label>
              <input
                id="email-address"
                name="email"
                type="email"
                autoComplete="email"
                required
                className={inputClass}
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="password" className={labelClass}>
                <Lock size={16} />
                Password
              </label>
              <div className="relative">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  className={`${inputClass} pr-11`}
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                {passwordToggle}
              </div>
            </div>
          </div>

          <div className="space-y-4">
            {submitButton(
              <>
                <LogIn size={18} />
                <span>Sign in</span>
              </>,
              'Signing in...',
            )}
            <div className="text-center">
              <p className="text-sm text-white/70">
                Don't have an account?{' '}
                <a href="mailto:office@amerbilling.com" className="font-medium text-primary-400 hover:text-primary-300 transition-colors">
                  email office@amerbilling.com
                </a>
              </p>
            </div>
          </div>
        </form>
      )}

      {stage.kind === 'code' && (
        <form className="space-y-6" onSubmit={handleCodeSubmit}>
          {messages}
          <div>
            <label htmlFor="sign-in-code" className={labelClass}>
              <ShieldCheck size={16} />
              Sign-in code
            </label>
            <div className="relative">
              <input
                id="sign-in-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,7}"
                maxLength={7}
                required
                autoFocus
                className={`${inputClass} text-center text-lg tracking-[0.5em]`}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/[^0-9 ]/g, ''))}
              />
            </div>
            <p className="mt-2 text-xs text-white/60">Check your inbox, and your spam folder if it hasn't arrived.</p>
          </div>

          <div className="space-y-4">
            {submitButton(
              <>
                <ShieldCheck size={18} />
                <span>Verify and sign in</span>
              </>,
              'Checking...',
            )}
            <div className="flex justify-between text-sm text-white/70">
              <button type="button" className={linkButtonClass} onClick={() => backToPassword()} disabled={loading}>
                Use a different account
              </button>
              <button type="button" className={linkButtonClass} onClick={handleResend} disabled={loading || resendIn > 0}>
                {resendIn > 0 ? `Send a new code in ${resendIn}s` : 'Send a new code'}
              </button>
            </div>
          </div>
        </form>
      )}

      {stage.kind === 'change_password' && (
        <form className="space-y-6" onSubmit={handleNewPasswordSubmit}>
          {messages}
          <div className="rounded-md bg-amber-900/40 border border-amber-400/40 p-4 text-sm text-white/90 space-y-2">
            <p className="font-medium">Please choose a new password to continue.</p>
            <p>Your current password doesn't meet the new security rules: {stage.reason}</p>
            <ul className="list-disc pl-5 text-white/80">
              {PASSWORD_RULES.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </div>
          <div className="space-y-4">
            <div>
              <label htmlFor="new-password" className={labelClass}>
                <KeyRound size={16} />
                New password
              </label>
              <div className="relative">
                <input
                  id="new-password"
                  name="new-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  autoFocus
                  className={`${inputClass} pr-11`}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
                {passwordToggle}
              </div>
            </div>
            <div>
              <label htmlFor="confirm-password" className={labelClass}>
                <KeyRound size={16} />
                Confirm new password
              </label>
              <input
                id="confirm-password"
                name="confirm-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                className={inputClass}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-4">
            {submitButton(
              <>
                <LogIn size={18} />
                <span>Save password and sign in</span>
              </>,
              'Saving...',
            )}
            <div className="text-center text-sm">
              <button type="button" className={linkButtonClass} onClick={() => backToPassword()} disabled={loading}>
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}
    </AuthShell>
  )
}
