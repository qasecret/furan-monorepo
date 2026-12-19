import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { envSchema } from "../src/env.js";

const VALID_BASE = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://furan:devpw@localhost:5433/furan_dev",
  JWT_SECRET: "x".repeat(32),
};

describe("envSchema bootstrap fields", () => {
  it("accepts both bootstrap fields unset", () => {
    const result = envSchema.safeParse({ ...VALID_BASE });
    expect(result.success).toBe(true);
  });

  // compose.yml passes `${FURAN_BOOTSTRAP_ADMIN_EMAIL:-}`, so an operator who
  // removes the two lines from `.env` hands the api empty strings.
  it("treats empty values as unset", () => {
    const env = envSchema.parse({
      ...VALID_BASE,
      FURAN_BOOTSTRAP_ADMIN_EMAIL: "",
      FURAN_BOOTSTRAP_ADMIN_PASSWORD: "",
    });
    expect(env.FURAN_BOOTSTRAP_ADMIN_EMAIL).toBeUndefined();
    expect(env.FURAN_BOOTSTRAP_ADMIN_PASSWORD).toBeUndefined();
  });

  // Seeding needs both, so this boots with a warning and no admin.
  it("treats one empty value as unset and keeps the other", () => {
    const env = envSchema.parse({
      ...VALID_BASE,
      FURAN_BOOTSTRAP_ADMIN_EMAIL: "you@example.test",
      FURAN_BOOTSTRAP_ADMIN_PASSWORD: "",
    });
    expect(env.FURAN_BOOTSTRAP_ADMIN_EMAIL).toBe("you@example.test");
    expect(env.FURAN_BOOTSTRAP_ADMIN_PASSWORD).toBeUndefined();
  });

  // What the api prints at boot, and what the troubleshooting guide quotes.
  it("names the placeholder in each field's own error", () => {
    const result = envSchema.safeParse({
      ...VALID_BASE,
      FURAN_BOOTSTRAP_ADMIN_EMAIL: "change-me",
      FURAN_BOOTSTRAP_ADMIN_PASSWORD: "change-me-run: openssl rand -hex 24",
    });
    const errors = result.error?.flatten().fieldErrors;
    expect(errors?.FURAN_BOOTSTRAP_ADMIN_EMAIL).toContain(
      "FURAN_BOOTSTRAP_ADMIN_EMAIL must be replaced from .env.example placeholder",
    );
    expect(errors?.FURAN_BOOTSTRAP_ADMIN_PASSWORD).toContain(
      "FURAN_BOOTSTRAP_ADMIN_PASSWORD must be replaced from .env.example placeholder",
    );
  });

  it("accepts a valid email + ≥8-char password", () => {
    const result = envSchema.safeParse({
      ...VALID_BASE,
      FURAN_BOOTSTRAP_ADMIN_EMAIL: "you@example.test",
      FURAN_BOOTSTRAP_ADMIN_PASSWORD: "correct-horse-battery-staple",
    });
    expect(result.success).toBe(true);
  });

  it("refuses the `change-me` placeholder for email", () => {
    const result = envSchema.safeParse({
      ...VALID_BASE,
      FURAN_BOOTSTRAP_ADMIN_EMAIL: "change-me",
      FURAN_BOOTSTRAP_ADMIN_PASSWORD: "correct-horse-battery-staple",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const msg = JSON.stringify(result.error.issues);
      expect(msg).toMatch(
        /must be replaced from \.env\.example placeholder|Invalid email/,
      );
    }
  });

  it("refuses a malformed email", () => {
    const result = envSchema.safeParse({
      ...VALID_BASE,
      FURAN_BOOTSTRAP_ADMIN_EMAIL: "not-an-email",
      FURAN_BOOTSTRAP_ADMIN_PASSWORD: "correct-horse-battery-staple",
    });
    expect(result.success).toBe(false);
  });

  it("refuses the `change-me-run:` placeholder prefix for password", () => {
    const result = envSchema.safeParse({
      ...VALID_BASE,
      FURAN_BOOTSTRAP_ADMIN_EMAIL: "you@example.test",
      FURAN_BOOTSTRAP_ADMIN_PASSWORD: "change-me-run: openssl rand -hex 24",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const msg = JSON.stringify(result.error.issues);
      expect(msg).toMatch(/must be replaced from \.env\.example placeholder/);
    }
  });

  it("refuses a password shorter than 8 chars", () => {
    const result = envSchema.safeParse({
      ...VALID_BASE,
      FURAN_BOOTSTRAP_ADMIN_EMAIL: "you@example.test",
      FURAN_BOOTSTRAP_ADMIN_PASSWORD: "short77",
    });
    expect(result.success).toBe(false);
  });
});

describe("envSchema JWT_SECRET", () => {
  // The value `.env.example` ships. It is public and longer than 32 chars, so
  // the length check alone let an install sign sessions with a known key.
  const exampleLine = readFileSync(
    new URL("../../../.env.example", import.meta.url),
    "utf8",
  )
    .split("\n")
    .find((line) => line.startsWith("JWT_SECRET="));
  const exampleSecret = (exampleLine ?? "")
    .slice("JWT_SECRET=".length)
    .replace(/^"|"$/g, "");

  it("refuses the value shipped in .env.example", () => {
    expect(exampleSecret.length).toBeGreaterThanOrEqual(32);
    const result = envSchema.safeParse({
      ...VALID_BASE,
      JWT_SECRET: exampleSecret,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(JSON.stringify(result.error.issues)).toMatch(
        /JWT_SECRET must be replaced from \.env\.example placeholder/,
      );
    }
  });

  // `docker run --env-file` passes the quotes through; a hand edit can leave a
  // space in front.
  it.each([
    `"${exampleSecret}"`,
    ` ${exampleSecret}`,
    exampleSecret.toUpperCase(),
  ])("refuses the same value as %j", (JWT_SECRET) => {
    const result = envSchema.safeParse({ ...VALID_BASE, JWT_SECRET });
    expect(result.success).toBe(false);
  });

  it("refuses a secret shorter than 32 chars", () => {
    const result = envSchema.safeParse({
      ...VALID_BASE,
      JWT_SECRET: "x".repeat(31),
    });
    expect(result.success).toBe(false);
  });

  it("accepts a 64-char hex secret", () => {
    const result = envSchema.safeParse({
      ...VALID_BASE,
      JWT_SECRET: "ab".repeat(32),
    });
    expect(result.success).toBe(true);
  });
});
