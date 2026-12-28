# Matrix

Medical billing app: a rebuilt server for the existing Matrix screens and database.

| Folder | Contents |
| --- | --- |
| `server/` | API: Node.js 22, Fastify, TypeScript |
| `db/` | Database migrations and reference data |
| `scripts/` | Local PostgreSQL helper |
| `client/` | The Matrix screens, copied from the current app and connected step by step |

## Start

You need Node.js 22 and PostgreSQL installed (tested with PostgreSQL 17).

```bash
npm run setup        # first time: packages, local database, tables, made-up data
npm run dev          # server on http://localhost:4001
npm run dev:client   # in a second terminal: screens on http://localhost:5173
```

Check the server at <http://localhost:4001/health/ready>. Then sign in at <http://localhost:5173/login>
with a test login that `npm run db:seed` prints, for example `billing@matrix.test` / `matrix-local-only`.

## Sign-in

1. Email and password.
2. A 6-digit code sent by email, valid for 10 minutes. Locally nothing is sent: the email, code
   included, appears in the `npm run dev` terminal.
3. Only if the password doesn't meet the rules (12+ characters, not common, not the person's
   name or email): a new password, then the person is signed in.

5 wrong passwords or codes lock that email for 15 minutes, and 20 failures from one address block
the address. Lockouts and pending codes are kept in the server's memory, so the database is not
changed; restarting the server clears them. Changing a password signs the person out everywhere
else, in the current app too.

Sessions use the existing `server_refresh_tokens` table. Sessions from the current app are not
accepted here, so it can't be used to skip the code.

## Accounts

There is no public sign-up. Only a super admin adds users, in Settings → User Management. The
new person gets an email with a link to choose their own password; nobody else ever knows it.
The link works once and expires after 3 days. The envelope button next to a user sends a new
link, which also works as a password reset; earlier links stop working.

Links are kept in the existing `invite_tokens` table, as a hash only, so the database is not
changed and a copy of it can't be used to open a link. Archiving or deleting a user asks for the
super admin's own password, and the server checks it.

## Roles and clinics

The server decides what each person may do; the screens only hide what won't work. On every
request it reads the person's role and clinics from the database, so a change applies at once.

- What each role may read or change is one table, `PERMISSIONS` in `server/src/auth/access.ts`.
  The view-only roles change nothing but their own timecard.
- A super admin reaches every clinic. Everyone else reaches only their own clinics: admins too, as
  the screens have always shown. A provider's clinics are those of their provider record.
- Another clinic's record answers "not found", so it doesn't reveal that it exists.
- In User Management, a super admin changes anyone except other super admins. An admin changes
  only the staff and providers in their clinics: name, pay, NPI, and which of the admin's own
  clinics they work at. Role, email, color and a provider's level, cut and rate are the super
  admin's. Nobody changes their own role.
- `GET /api/me/access` tells the screens what the signed-in person may do.
- `server/test/roles.test.ts` writes the rules out again as a grid of roles and areas, and calls
  every route as one person of each role: allowed people get a real answer, refused people get "no
  access" and change nothing. Changing a rule means changing it in the grid too, and a new route
  fails the tests until the grid file says who may use it.

## Server settings

For the server, set `EMAIL_MODE=smtp` and the `SMTP_*` settings in `server/.env` (see
`server/.env.example`), a new `JWT_SECRET`, `APP_ORIGIN` (the address people open, which invite
links point to), and `TRUST_PROXY=true` behind nginx.

`npm run setup` creates a separate PostgreSQL instance in `.local/`, on port 5433. It doesn't touch
a PostgreSQL server you already run. To use your own server, create `server/.env` from
`server/.env.example` and skip the `db:start` commands.

## Commands

| Command | What it does |
| --- | --- |
| `npm run check` | Type check server and screens, and run all tests |
| `npm run build:client` | Build the screens for the server, into `client/dist` |
| `npm run db:start` / `db:stop` | Start or stop the local database |
| `npm run db:migrate` | Apply new migrations |
| `npm run db:seed` | **Wipe** the local database and load the made-up data again |
| `npm run db:baseline` | First time on an existing Matrix database only (see below) |

`db:seed` refuses to run on anything except a local database named `*_dev` or `*_test`.
It prints a test login for every role.

## Migrations

Files in `db/migrations` run in order, once each. Never edit one that has been applied; add a new one.

An existing Matrix database already has the tables in `0001_baseline.sql`. Take a backup, run
`npm run db:baseline` once to record that, then use `npm run db:migrate` as normal.

## Patient data

Never put real patient data, database dumps or passwords in this repository. Git ignores `.env`
files, dumps, CSV files and any SQL outside `db/`.
