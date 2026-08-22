import { loadEnv } from './env';
import { z } from 'zod';
loadEnv();

// Zod v4: Use z.url() for URL validation
const urlString = z
  .url()
  .transform((url) => url.toString())
  .pipe(z.string());

const optionalUrlString = z
  .union([z.url(), z.literal('')])
  .optional()
  .transform((url) => url?.toString());

const booleanish = z
  .union([z.boolean(), z.string(), z.number()])
  .optional()
  .transform((value) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (!value) return false;

    const normalized = value.trim().toLowerCase();
    return (
      normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on'
    );
  });

export const EnvSchema = z
  .object({
    // Server
    PORT: z.coerce.number().default(3003),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),

    // Database (shared with other services)
    DATABASE_URL: urlString,

    // Redis
    REDIS_URL: z.string().optional(),

    // Slack OAuth
    SLACK_CLIENT_ID: z.string().optional(),
    SLACK_CLIENT_SECRET: z.string().optional(),
    SLACK_SIGNING_SECRET: z.string().optional(),
    SLACK_REDIRECT_URI: optionalUrlString,
    SLACK_SUCCESS_REDIRECT_URI: optionalUrlString,
    SLACK_CHAT_SDK_FORCE_DISABLED: booleanish.default(false),
    SLACK_CHAT_SDK_USER_NAME: z.string().default('collabute'),

    // Microsoft Teams (Entra app + Bot Framework)
    TEAMS_APP_ID: z.string().optional(),
    TEAMS_APP_SECRET: z.string().optional(),
    TEAMS_APP_PASSWORD: z.string().optional(),
    TEAMS_REDIRECT_URI: optionalUrlString,
    TEAMS_SUCCESS_REDIRECT_URI: optionalUrlString,
    TEAMS_ERROR_REDIRECT_URI: optionalUrlString,
    TEAMS_GATEWAY_DOMAIN: z.string().optional(),
    TEAMS_CHAT_SDK_FORCE_DISABLED: booleanish.default(false),
    TEAMS_CHAT_SDK_USER_NAME: z.string().default('Collabute'),

    // iMessage via Photon/Spectrum
    PHOTON_PROJECT_ID: z.string().optional(),
    PHOTON_PROJECT_SECRET: z.string().optional(),
    SPECTRUM_PROJECT_ID: z.string().optional(),
    SPECTRUM_PROJECT_SECRET: z.string().optional(),
    PROJECT_ID: z.string().optional(),
    PROJECT_SECRET: z.string().optional(),
    PHOTON_IMESSAGE_PHONE_NUMBER: z.string().optional(),

    // Token encryption (for Slack OAuth tokens)
    TOKEN_ENCRYPTION_KEY: z.string().optional(),

    // Inngest
    INNGEST_EVENT_KEY: z.string().optional(),
    INNGEST_SIGNING_KEY: z.string().optional(),

    // Service URLs (for cross-service communication)
    API_GATEWAY_URL: optionalUrlString,
    MEETINGS_SERVICE_URL: optionalUrlString,
    TASKS_SERVICE_URL: optionalUrlString,

    // Internal service authentication
    INTERNAL_SERVICE_KEY: z.string().min(32).optional(),
    POSTHOG_PROJECT_API_KEY: z.string().optional(),
    POSTHOG_PERSONAL_API_KEY: z.string().optional(),
    POSTHOG_HOST: optionalUrlString,

    // AI Gateway (all text-generation access)
    AI_GATEWAY_API_KEY: z.string().min(1).optional(),

    // App URLs
    APP_URL: z
      .url()
      .default('http://localhost:3003')
      .transform((url) => url.toString()),
    FRONTEND_URL: z
      .url()
      .default('http://localhost:3000')
      .transform((url) => url.toString()),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.INTERNAL_SERVICE_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['INTERNAL_SERVICE_KEY'],
        message: 'INTERNAL_SERVICE_KEY is required in production',
      });
    }
    if (env.NODE_ENV === 'production' && !env.TOKEN_ENCRYPTION_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['TOKEN_ENCRYPTION_KEY'],
        message: 'TOKEN_ENCRYPTION_KEY is required in production',
      });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export function validateEnv(): Env {
  const result = EnvSchema.safeParse(process.env);

  if (!result.success) {
    console.error('Environment validation warnings:');
    for (const issue of result.error.issues) {
      console.error(`  - ${issue.path.join('.')}: ${issue.message}`);
    }
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Invalid environment variables');
    }
    console.warn('Continuing with partial configuration...');
    return process.env as unknown as Env;
  }

  return result.data;
}
