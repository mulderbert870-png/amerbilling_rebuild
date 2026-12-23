import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const flag = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((v) => v === true || ['true', '1', 'yes'].includes(String(v ?? '').toLowerCase()))

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().default('127.0.0.1'),
    PORT: z.coerce.number().int().min(0).max(65535).default(4001),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    DATABASE_URL: z.string().min(1),
    /** Signs sign-in tokens. Must differ from the current app's secret, so its tokens are not accepted here. */
    JWT_SECRET: z.string().min(32),
    /** Set when a proxy such as nginx sits in front, so lockouts see the visitor's address, not the proxy's. */
    TRUST_PROXY: flag,
    /** "console" prints emails, sign-in codes included, to the server log. Development only. */
    EMAIL_MODE: z.enum(['console', 'smtp']).default('console'),
    EMAIL_FROM: z.string().optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(465),
    SMTP_SECURE: flag,
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    /**
     * Where people open the app, e.g. https://matrix.example.com. Invite links point here. Taken
     * from settings, never from the browser, so a link cannot be pointed at another site.
     */
    APP_ORIGIN: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .string()
        .url()
        .refine((u) => /^https?:\/\//.test(u), 'must start with http:// or https://')
        .optional(),
    ),
  })
  .superRefine((c, ctx) => {
    if (c.EMAIL_MODE === 'console' && c.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['EMAIL_MODE'], message: 'must be "smtp" in production' })
    }
    if (c.EMAIL_MODE === 'smtp') {
      for (const key of ['EMAIL_FROM', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD'] as const) {
        if (!c[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'is required when EMAIL_MODE is "smtp"' })
      }
    }
    if (c.NODE_ENV === 'production' && !c.APP_ORIGIN) {
      ctx.addIssue({ code: 'custom', path: ['APP_ORIGIN'], message: 'must be set to the address of the app in production' })
    }
  })
  .transform((c) => ({ ...c, APP_ORIGIN: (c.APP_ORIGIN ?? 'http://localhost:5173').replace(/\/+$/, '') }))

export type Config = z.infer<typeof schema>

/** Loads server/.env if it exists. Variables that are already set win over the file. */
export function loadEnvFile(): void {
  const file = fileURLToPath(new URL('../.env', import.meta.url))
  if (existsSync(file)) process.loadEnvFile(file)
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    // Name the settings only: values may hold passwords.
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`)
    throw new Error(`Invalid settings. Check server/.env:\n${problems.join('\n')}`)
  }
  return parsed.data
}
