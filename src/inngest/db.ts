import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../database/schema';

// Standalone database client for Inngest functions
// These run outside NestJS DI context

let poolInstance: Pool | null = null;

function getPool(): Pool {
  if (!poolInstance) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL environment variable is required');
    }

    poolInstance = new Pool({
      connectionString,
      max: 5, // Lower limit for serverless context
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 5000,
    });
  }
  return poolInstance;
}

export function getDb() {
  return drizzle(getPool(), { schema });
}

export { schema };
