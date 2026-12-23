import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'

/** Shared look of the sign-in and choose-password pages. */

export const authInputClass =
  'appearance-none relative block w-full px-4 py-3 pl-10 border border-white/20 bg-white/10 backdrop-blur-sm placeholder-white/50 text-white rounded-lg focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 sm:text-sm transition-all'
export const authLabelClass = 'block text-sm font-medium text-white/90 mb-2 flex items-center gap-2'
export const authSubmitClass =
  'group relative w-full flex justify-center items-center gap-2 py-3 px-4 border border-transparent text-sm font-medium rounded-lg text-white bg-gradient-to-r from-primary-600 to-primary-700 hover:from-primary-700 hover:to-primary-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary-500 disabled:opacity-50 disabled:cursor-not-allowed shadow-lg transform hover:-translate-y-0.5 transition-all duration-200'
export const authLinkButtonClass =
  'font-medium text-primary-400 hover:text-primary-300 transition-colors disabled:text-white/40 disabled:cursor-not-allowed'

export function AuthMessages({ error, notice }: { error: string; notice?: string }) {
  return (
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
}

export function AuthSubmitButton({ loading, busy, children }: { loading: boolean; busy: string; children: React.ReactNode }) {
  return (
    <button type="submit" disabled={loading} className={authSubmitClass}>
      {loading ? (
        <>
          <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div>
          <span>{busy}</span>
        </>
      ) : (
        children
      )}
    </button>
  )
}

export default function AuthShell({ children }: { children: React.ReactNode }) {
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

          {children}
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
