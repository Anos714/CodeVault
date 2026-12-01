import { betterAuth } from "better-auth";
import { describe, expect, it } from "vitest";

import { resolveAuthBaseConfig } from "@/server/auth";

function createTestAuth(env: Record<string, string | undefined>) {
  const baseConfig = resolveAuthBaseConfig(env);
  return betterAuth({
    appName: "CodeVault",
    secret: "test-secret-with-at-least-32-characters-0123456789",
    baseURL: baseConfig.baseURL,
    advanced: {
      disableOriginCheck: false,
      trustedProxyHeaders: true,
      useSecureCookies: baseConfig.useSecureCookies,
    },
    socialProviders: {
      google: { clientId: "google-id", clientSecret: "google-secret" },
      github: { clientId: "github-id", clientSecret: "github-secret" },
    },
  });
}

describe("resolveAuthBaseConfig", () => {
  it("allows loopback hosts on any port in development", () => {
    const config = resolveAuthBaseConfig({
      NODE_ENV: "development",
      BETTER_AUTH_URL: "http://localhost:3000",
    });

    expect(config.baseURL.fallback).toBe("http://localhost:3000");
    expect(config.baseURL.allowedHosts).toContain("localhost:*");
    expect(config.baseURL.allowedHosts).toContain("127.0.0.1:*");
    expect(config.baseURL.allowedHosts).toContain("[::1]:*");
    expect(config.useSecureCookies).toBe(false);
  });

  it("prefers non-loopback deployment origins in production even if BETTER_AUTH_URL is localhost", () => {
    const config = resolveAuthBaseConfig({
      NODE_ENV: "production",
      BETTER_AUTH_URL: "http://localhost:3000",
      VERCEL_PROJECT_PRODUCTION_URL: "codevault.example.com",
      VERCEL_URL: "codevault-preview.vercel.app",
    });

    expect(config.baseURL.fallback).toBe("https://codevault.example.com");
    expect(config.baseURL.allowedHosts).toEqual([
      "localhost:3000",
      "codevault.example.com",
      "codevault-preview.vercel.app",
    ]);
    expect(config.useSecureCookies).toBe(true);
  });

  it("includes BETTER_AUTH_TRUSTED_ORIGINS patterns", () => {
    const config = resolveAuthBaseConfig({
      NODE_ENV: "production",
      BETTER_AUTH_URL: "https://codevault.example.com",
      BETTER_AUTH_TRUSTED_ORIGINS:
        "https://www.codevault.example.com,https://*.vercel.app",
    });

    expect(config.baseURL.allowedHosts).toContain("www.codevault.example.com");
    expect(config.baseURL.allowedHosts).toContain("*.vercel.app");
  });
});

describe("social sign-in origin handling", () => {
  it("accepts Google and GitHub sign-in from localhost, 127.0.0.1, [::1], and alternate dev ports", async () => {
    const testAuth = createTestAuth({
      NODE_ENV: "development",
      BETTER_AUTH_URL: "http://localhost:3000",
    });

    for (const origin of [
      "http://localhost:3000",
      "http://127.0.0.1:3000",
      "http://localhost:3001",
      "http://[::1]:3000",
    ]) {
      for (const provider of ["google", "github"] as const) {
        const res = await testAuth.handler(
          new Request(`${origin}/api/auth/sign-in/social`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin,
              host: new URL(origin).host,
              cookie: "existing=1",
            },
            body: JSON.stringify({ provider, callbackURL: "/dashboard" }),
          }),
        );

        expect(res.status).toBe(200);
        const body = (await res.json()) as { url: string; redirect: boolean };
        expect(body.redirect).toBe(true);
        const authUrl = new URL(body.url);
        expect(authUrl.searchParams.get("redirect_uri")).toBe(
          `${origin}/api/auth/callback/${provider}`,
        );
      }
    }
  });

  it("accepts proxied production and preview Vercel origins without 403", async () => {
    const testAuth = createTestAuth({
      NODE_ENV: "production",
      VERCEL_PROJECT_PRODUCTION_URL: "codevault.example.com",
      VERCEL_URL: "codevault-git-main.vercel.app",
    });

    for (const host of [
      "codevault.example.com",
      "codevault-git-main.vercel.app",
    ]) {
      const origin = `https://${host}`;
      const res = await testAuth.handler(
        new Request("http://127.0.0.1:3000/api/auth/sign-in/social", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin,
            "x-forwarded-host": host,
            "x-forwarded-proto": "https",
          },
          body: JSON.stringify({ provider: "google", callbackURL: "/dashboard" }),
        }),
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { url: string };
      expect(new URL(body.url).searchParams.get("redirect_uri")).toBe(
        `${origin}/api/auth/callback/google`,
      );
    }
  });

  it("still rejects untrusted origins with 403", async () => {
    const testAuth = createTestAuth({
      NODE_ENV: "production",
      BETTER_AUTH_URL: "https://codevault.example.com",
    });

    const res = await testAuth.handler(
      new Request("https://codevault.example.com/api/auth/sign-in/social", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.example",
          cookie: "better-auth.session_token=abc",
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({ provider: "github", callbackURL: "/dashboard" }),
      }),
    );

    expect(res.status).toBe(403);
  });
});
