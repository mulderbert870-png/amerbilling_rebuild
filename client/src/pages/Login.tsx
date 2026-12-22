import { useState, useEffect } from 'react'
import { useNavigate, Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import type { ApiError, SignInStep } from '@/lib/nativeClient'
import { PASSWORD_RULES } from '@/lib/passwordRules'
import { ArrowLeft, Mail, Lock, LogIn, Eye, EyeOff, KeyRound, ShieldCheck } from 'lucide-react'

/** Sign-in is: email and password → 6-digit code sent by email → a new password, only if the old one no longer meets the rules. */
type Stage =
  | { kind: 'password' }
  | { kind: 'code'; challengeId: string; emailHint: string }
  | { kind: 'change_password'; challengeId: string; reason: string }

const inputClass =
  'appearance-none relative block w-full px-4 py-3 pl-10 border border-white/20 bg-white/10 backdrop-blur-sm placeholder-white/50 text-white rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 sm:text-sm transition-all'
const labelClass = 'block text-sm font-medium text-white/90 mb-2 flex items-center gap-2'
const submitClass =
  'group relative w-full flex justify-center items-center gap-2 py-3 px-4 border border-transparent text-sm font-medium rounded-lg text-white bg-gradient-to-r from-primary-600 to-primary-700 hover:from-primary-700 hover:to-primary-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500 disabled:opacity-50 disabled:cursor-not-allowed shadow-lg transform hover:-translate-y-0.5 transition-all duration-200'
const linkButtonClass =
  'font-medium text-primary-400 hover:text-primary-300 transition-colors disabled:text-white/40 disabled:cursor-not-allowed'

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

  // Pre-fill email and password when user opens the invite link (?email=...&invite=token)
  useEffect(() => {
    const inviteToken = searchParams.get('invite')
    const emailParam = searchParams.get('email')
    if (!inviteToken || !emailParam) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/get-invite-credentials?token=${encodeURIComponent(inviteToken)}`)
        if (cancelled) return
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          setError(data.error || 'Invalid or expired sign-in link.')
          setSearchParams((p) => {
            p.delete('invite')
            return p
          })
          return
        }
        const data = await res.json()
        setEmail(data.email || '')
        setPassword(data.password || '')
        setSearchParams((p) => {
          p.delete('invite')
          return p
        })
      } catch {
        if (!cancelled) setError('Could not load sign-in details.')
      }
    })()
    return () => { cancelled = true }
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
    <button type="submit" disabled={loading} className={submitClass}>
      {loading ? (
        <>
          <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
          <span>{busy}</span>
        </>
      ) : (
        idle
      )}
    </button>
  )

  const messages = (
    <>
      {error && (
        <div role="alert" className="rounded-md bg-red-900/50 border border-red-500/50 p-4 backdrop-blur-sm">
          <div className="text-sm text-red-200">{error}</div>
        </div>
      )}
      {notice && !error && (
        <div role="status" className="rounded-md bg-primary-900/40 border border-primary-400/40 p-4 backdrop-blur-sm">
          <div className="text-sm text-white/90">{notice}</div>
        </div>
      )}
    </>
  )

  return (
    <div
      className="min-h-screen flex items-center justify-center py-12 px-4 sm:px-6 lg:px-8 relative"
      style={{
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundAttachment: 'fixed',
      }}
    >
      {/* Dark overlay for better text readability */}
      <div className="absolute inset-0 bg-gradient-to-br from-slate-900/90 via-blue-900/85 to-slate-900/90"></div>

      {/* Animated background elements */}
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute -top-40 -right-40 w-80 h-80 bg-primary-500 rounded-full mix-blend-multiply filter blur-xl opacity-20 animate-blob"></div>
        <div className="absolute -bottom-40 -left-40 w-80 h-80 bg-purple-500 rounded-full mix-blend-multiply filter blur-xl opacity-20 animate-blob animation-delay-2000"></div>
        <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 w-80 h-80 bg-pink-500 rounded-full mix-blend-multiply filter blur-xl opacity-20 animate-blob animation-delay-4000"></div>
      </div>

      <div className="relative z-10 max-w-xl w-full space-y-8">

        <div className="bg-white/10 backdrop-blur-md rounded-2xl p-8 border border-white/20 shadow-2xl">
          <div className="text-center mb-8 relative">
            <Link
              to="/"
              className="absolute -top-6 -left-6 inline-flex items-center gap-2 text-white/70 hover:text-white transition-colors mb-4"
            >
              <ArrowLeft size={20} />
              <span>Back to Home</span>
            </Link>

            <img
              src="/Matrix%20logo.png"
              alt="AMBC Logo"
              width={240}
              height={240}
              className="mx-auto mb-0 max-h-80 w-auto object-cover"
            />
          </div>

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
                    <Link to="/signup" className="font-medium text-primary-400 hover:text-primary-300 transition-colors">
                      email office@amerbilling.com
                    </Link>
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
        </div>
      </div>

      <style>{`
        @keyframes blob {
          0%, 100% {
            transform: translate(0, 0) scale(1);
          }
          33% {
            transform: translate(30px, -50px) scale(1.1);
          }
          66% {
            transform: translate(-20px, 20px) scale(0.9);
          }
        }
        .animate-blob {
          animation: blob 7s infinite;
        }
        .animation-delay-2000 {
          animation-delay: 2s;
        }
        .animation-delay-4000 {
          animation-delay: 4s;
        }
      `}</style>
    </div>
  )
}
