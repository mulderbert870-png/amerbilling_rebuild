# Matrix

Medical billing app: a rebuilt server for the existing Matrix screens and database.

| Folder | Contents |
| --- | --- |
| `server/` | API: Node.js 22, Fastify, TypeScript |
| `db/` | Database migrations and reference data |
| `scripts/` | Local PostgreSQL helper |
| `client/` | The Matrix screens (added in phase 2.5) |

## Start

You need Node.js 22 and PostgreSQL installed (tested with PostgreSQL 17).

```bash
npm run setup   # first time: packages, local database, tables, made-up data
npm run dev     # server on http://localhost:4001
```

Check it at <http://localhost:4001/health/ready>.

`npm run setup` creates a separate PostgreSQL instance in `.local/`, on port 5433. It doesn't touch
a PostgreSQL server you already run. To use your own server, create `server/.env` from
`server/.env.example` and skip the `db:start` commands.

## Commands

| Command | What it does |
| --- | --- |
| `npm run check` | Type check and all tests |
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
