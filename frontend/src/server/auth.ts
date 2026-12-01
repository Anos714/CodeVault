/**
 * Better Auth instance — the auth spine of CodeVault.
 *
 * - Google and GitHub sign-in, configured lazily from env so the app still
 *   boots without OAuth credentials (the provider is simply skipped and the
 *   demo account keeps working).
 * - Email/password is enabled *only* for the seeded demo account; public
 *   sign-up over that flow is turned off.
 * - Sessions live in Postgres through the Drizzle adapter; the `user` row
 *   carries `defaultPrivate` as an additional field backing the settings
 *   toggle.
 *
 * Import this only from server code (server components, route handlers,
 * server actions). The client side talks to `@/lib/auth-client`.
 */

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

import { db } from "./db";
import {
  account,
  session,
  user,
  verification,
} from "./db/schema";

const LOCAL_DEV_HOSTS = [
  "localhost:*",
  "localhost",
  "127.0.0.1:*",
  "127.0.0.1",
  "[::1]:*",
  "[::1]",
];

function extractOrigin(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    return new URL(withScheme).origin;
  } catch {
    return null;
  }
}

function extractHostPattern(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withoutScheme = trimmed.replace(/^https?:\/\//i, "");
  const authority = withoutScheme.split(/[/?#]/)[0]?.trim();
  return authority || null;
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const { hostname } = new URL(origin);
    return (
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * Resolve dynamic `baseURL` / `allowedHosts` so social OAuth works across
 * localhost/127.0.0.1/alternate dev ports as well as Vercel preview and
 * production domains behind reverse proxies without triggering 403
 * `INVALID_ORIGIN` rejections.
 */
export function resolveAuthBaseConfig(
  env: Record<string, string | undefined> = process.env,
) {
  const isProd = env.NODE_ENV === "production";
  const envOrigins = [
    env.BETTER_AUTH_URL,
    env.NEXT_PUBLIC_SITE_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
    env.VERCEL_BRANCH_URL,
    env.VERCEL_URL,
  ]
    .map(extractOrigin)
    .filter((origin): origin is string => origin !== null);

  const fallback =
    (isProd ? envOrigins.find((origin) => !isLoopbackOrigin(origin)) : null) ??
    envOrigins[0] ??
    "http://localhost:3000";

  const allowLoopback = !isProd || isLoopbackOrigin(fallback);

  const allowedHosts = Array.from(
    new Set(
      [
        ...envOrigins.map((origin) => new URL(origin).host),
        ...(env.BETTER_AUTH_TRUSTED_ORIGINS?.split(",") ?? [])
          .map(extractHostPattern)
          .filter((host): host is string => host !== null),
        ...(allowLoopback ? LOCAL_DEV_HOSTS : []),
      ],
    ),
  );

  return {
    baseURL: {
      allowedHosts,
      fallback,
      protocol: "auto" as const,
    },
    useSecureCookies: fallback.startsWith("https://"),
  };
}

/**
 * A social provider is only registered when its credentials are fully
 * configured — without env values the entry is simply absent, so the app
 * boots with whatever OAuth providers are available.
 */
function socialProviders() {
  const googleId = process.env.GOOGLE_CLIENT_ID;
  const googleSecret = process.env.GOOGLE_CLIENT_SECRET;
  const githubId = process.env.GITHUB_CLIENT_ID;
  const githubSecret = process.env.GITHUB_CLIENT_SECRET;

  return {
    ...(googleId &&
      googleSecret && {
        google: { clientId: googleId, clientSecret: googleSecret },
      }),
    ...(githubId &&
      githubSecret && {
        github: { clientId: githubId, clientSecret: githubSecret },
      }),
  };
}

const authBaseConfig = resolveAuthBaseConfig();

export const auth = betterAuth({
  appName: "CodeVault",
  baseURL: authBaseConfig.baseURL,
  advanced: {
    trustedProxyHeaders: true,
    useSecureCookies: authBaseConfig.useSecureCookies,
  },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: { user, session, account, verification },
  }),
  emailAndPassword: {
    enabled: true,
    // the password flow exists only for the seeded demo account —
    // scripts/seed.ts provisions it, and nobody else can register this way
    disableSignUp: true,
  },
  user: {
    additionalFields: {
      /** backs the "New snippets default to private" toggle in settings */
      defaultPrivate: {
        type: "boolean",
        required: false,
        defaultValue: true,
      },
    },
  },
  socialProviders: socialProviders(),
});

export type Session = Awaited<ReturnType<typeof auth.api.getSession>>;
