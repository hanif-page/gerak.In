import { PROTOCOL_VERSION } from '@gerak-in/contracts';
import { z } from 'zod';

const DEFAULT_CORS =
  'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:4173,http://localhost:4173';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  MONGODB_URI: z
    .string({ required_error: 'MONGODB_URI is required (see .env.example)' })
    .min(1, 'MONGODB_URI is required (see .env.example)')
    .refine((v) => /^mongodb(\+srv)?:\/\//.test(v), 'must start with mongodb:// or mongodb+srv://'),
  /** Demo profile weight used for calorie estimates. Never committed. */
  DEMO_WEIGHT_KG: z.coerce
    .number({ invalid_type_error: 'DEMO_WEIGHT_KG must be a number' })
    .positive('DEMO_WEIGHT_KG must be > 0')
    .max(400),
  PROTOCOL_VERSION: z.literal(PROTOCOL_VERSION).default(PROTOCOL_VERSION),
  CORS_ORIGINS: z
    .string()
    .default(DEFAULT_CORS)
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)),
});

export type AppConfig = z.infer<typeof envSchema>;

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

/** Validates the environment and fails fast with a readable message. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`),
    );
  }
  return parsed.data;
}
