import { PrismaClient } from '@prisma/client'

const realUrl = process.env.DATABASE_URL
if (!realUrl) {
  throw new Error('DATABASE_URL is required.')
}

export const realPrisma = new PrismaClient({
  datasources: { db: { url: realUrl } }
})

/** Returns the personal database client (single-tenant PIE). */
export async function getPrisma(): Promise<PrismaClient> {
  return realPrisma
}
