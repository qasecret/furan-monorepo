import { z } from "zod";

import { parseTrustProxy } from "./lib/trust-proxy.js";

/**
 * compose.yml forwards an optional setting as `${NAME:-}`, so one the operator
 * left out arrives as an empty string. Not a union with `""`: that would hide
 * the field's own error messages behind a generic one.
 */
const emptyAsUnset = (value: unknown): unknown =>
  value === "" ? undefined : value;

export const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default("0.0.0.0"),

  DATABASE_URL: z.string().min(1),
  /**
   * ADR-058: optional connection string for the non-owner `furan_app` role the
   * API connects as, so Postgres RLS applies to its queries. When unset the API
   * uses DATABASE_URL (the owner role, which BYPASSES RLS) — safe, but the RLS
   * backstop is then inactive for the API. Workers/CLIs/migrations always use
   * DATABASE_URL. Opt in only after granting `furan_app` LOGIN + a password.
   */
  DATABASE_URL_APP: z.string().min(1).optional(),
  REDIS_URL: z.string().default("redis://localhost:6379"),

  /**
   * Signs dashboard sessions. The `.env.example` placeholder is public and
   * longer than 32 chars, so it needs its own check: anyone could forge an
   * admin session on an install that kept it.
   */
  JWT_SECRET: z
    .string()
    .min(32, "JWT_SECRET must be ≥32 chars (fail-closed)")
    .refine(
      (v) => !/^[\s"']*change-me/i.test(v),
      "JWT_SECRET must be replaced from .env.example placeholder",
    ),
  JWT_EXPIRY: z.string().default("7d"),

  S3_ENDPOINT: z.string().url().default("http://localhost:9000"),
  S3_BUCKET: z.string().default("furan-dev"),
  S3_ACCESS_KEY: z.string().default("furan"),
  S3_SECRET_KEY: z.string().default("devpw_must_be_long"),

  OTLP_ENDPOINT: z.string().url().optional(),
  LOG_LEVEL: z
    .enum(["fatal", "error", "warn", "info", "debug", "trace"])
    .default("info"),

  /**
   * Optional one-shot admin seed. When BOTH keys are set AND the `users`
   * table is empty at API startup, seeds a single admin row with these
   * credentials. Ignored once any user exists. Placeholder values from
   * `.env.example` (`change-me*`) are refused so the API fails closed if
   * the operator forgets to fill them in. Empty counts as unset.
   */
  FURAN_BOOTSTRAP_ADMIN_EMAIL: z.preprocess(
    emptyAsUnset,
    z
      .string()
      .email()
      .refine(
        (v) => v !== "change-me",
        "FURAN_BOOTSTRAP_ADMIN_EMAIL must be replaced from .env.example placeholder",
      )
      .optional(),
  ),
  FURAN_BOOTSTRAP_ADMIN_PASSWORD: z.preprocess(
    emptyAsUnset,
    z
      .string()
      .min(8, "FURAN_BOOTSTRAP_ADMIN_PASSWORD must be ≥8 chars")
      .refine(
        (v) => !v.startsWith("change-me-run:"),
        "FURAN_BOOTSTRAP_ADMIN_PASSWORD must be replaced from .env.example placeholder",
      )
      .optional(),
  ),

  // CORS allowlist for browser-side calls from the dashboard. Comma-separate
  // for multiple origins (e.g. dev + staging). Required because the dashboard
  // is served from a different origin than the api (browser hits
  // localhost:3000 while the dashboard is on localhost:3001 in the default
  // self-host setup), so cross-origin POSTs with JSON bodies trigger a
  // preflight that 404s without an explicit CORS plugin.
  FURAN_DASHBOARD_ORIGIN: z.string().min(1).default("http://localhost:3001"),

  /**
   * DoS backstop: the maximum number of concurrent SSE streams a single API
   * instance will hold open across BOTH event endpoints
   * (`/api/v1/runs/:id/events` + `/api/v1/projects/:id/events`). Each open
   * stream pins a socket + a dedicated Redis subscriber connection, so an
   * unbounded fan-out lets an attacker exhaust file descriptors / Redis
   * clients. When the live count is at the cap, new stream requests are
   * rejected with 503 before the socket is hijacked. Generous default so it
   * never trips a legitimate deployment; lower it behind a small proxy.
   */
  SSE_MAX_CONNECTIONS: z.coerce.number().int().min(1).default(10000),

  /**
   * ADR-064 step B: the longest lifetime, in days, a new API token
   * (`furan_pat_*`) may have. The dashboard offers 7/30/90/180/365 days up to
   * this cap, and a new token defaults to 90 days (or the cap, if lower).
   * `0` lifts the cap and allows tokens that never expire.
   */
  FURAN_PAT_MAX_LIFETIME_DAYS: z.coerce.number().int().min(0).default(365),

  /**
   * ADR-063: which reverse proxies the API trusts for `X-Forwarded-For` —
   * i.e. what `req.ip` (and every per-IP rate limit) resolves to. Unset /
   * `false` (default) ignores XFF; a comma-separated IP / CIDR / `loopback`
   * list trusts XFF only from those proxies; `true` trusts every hop
   * (spoofable unless the API is reachable only via the proxy). Hop counts
   * are rejected — Fastify ignores them (ADR-065).
   * Kept as the raw string here; `parseTrustProxy` maps it for Fastify and
   * this refinement fails boot on anything it can't parse.
   */
  TRUST_PROXY: z
    .string()
    .optional()
    .superRefine((value, ctx) => {
      try {
        parseTrustProxy(value);
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: (err as Error).message,
        });
      }
    }),
});

export type Env = z.infer<typeof envSchema>;
