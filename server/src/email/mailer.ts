import type { FastifyBaseLogger } from 'fastify'
import nodemailer from 'nodemailer'
import type { Config } from '../config.js'

export type Email = { to: string; subject: string; text: string; html: string }

export interface Mailer {
  send(email: Email): Promise<void>
}

/** Prints emails to the log instead of sending them. The settings refuse this mode in production. */
export function consoleMailer(log: FastifyBaseLogger): Mailer {
  return {
    async send(email) {
      log.info(`Email not sent (EMAIL_MODE=console)\n  To: ${email.to}\n  Subject: ${email.subject}\n\n${email.text}\n`)
    },
  }
}

export function smtpMailer(config: Config): Mailer {
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE || config.SMTP_PORT === 465,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD },
  })
  return {
    async send(email) {
      await transport.sendMail({ from: `"Matrix" <${config.EMAIL_FROM}>`, ...email })
    },
  }
}

export function createMailer(config: Config, log: FastifyBaseLogger): Mailer {
  return config.EMAIL_MODE === 'smtp' ? smtpMailer(config) : consoleMailer(log)
}
