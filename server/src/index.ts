import { buildApp } from './app.js'
import { loadEnvFile, readConfig } from './config.js'

try {
  loadEnvFile()
  const config = readConfig()
  const app = await buildApp(config)

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    // Finishes running requests before exiting.
    process.once(signal, () => void app.close().then(() => process.exit(0)))
  }
  await app.listen({ host: config.HOST, port: config.PORT })
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}
