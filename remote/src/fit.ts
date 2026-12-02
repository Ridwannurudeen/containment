import * as jose from "jose";
import { FIT_ISSUER } from "./config.js";

export interface FitClaims extends jose.JWTPayload {
  app?: {
    id?: string;
    installationId?: string;
    apiBaseUrl?: string;
    appVersion?: string;
    environment?: { type?: string; id?: string };
    module?: { type?: string; key?: string };
  };
  context?: { cloudId?: string; siteUrl?: string };
  principal?: string;
}

export class FitError extends Error {}

/** The verified caller, scoped to one app installation so GetTask polls see the same tasks. */
export class ForgeUser {
  constructor(
    readonly fit: FitClaims,
    readonly userToken: string | undefined,
    readonly systemToken: string | undefined,
  ) {}

  get isAuthenticated(): boolean {
    return true;
  }

  get userName(): string {
    return this.fit.app?.installationId ?? "unknown-installation";
  }
}

export type FitVerifier = (
  authorization: string | undefined,
) => Promise<FitClaims>;

export function createFitVerifier(
  audience: string | string[],
  keys: jose.JWTVerifyGetKey,
): FitVerifier {
  const allowedApps = new Set(
    typeof audience === "string" ? [audience] : audience,
  );
  return async (authorization) => {
    const match = /^Bearer (.+)$/.exec(authorization ?? "");
    if (!match) throw new FitError("missing or malformed Authorization header");
    try {
      const { payload } = await jose.jwtVerify<FitClaims>(match[1], keys, {
        algorithms: ["RS256"],
        issuer: FIT_ISSUER,
        audience: [...allowedApps],
      });
      const appId = payload.app?.id;
      if (typeof appId !== "string" || !allowedApps.has(appId)) {
        throw new FitError("app.id claim does not match an allowed app");
      }
      const audiences = Array.isArray(payload.aud)
        ? payload.aud
        : [payload.aud];
      if (!audiences.includes(appId)) {
        throw new FitError("app.id claim does not match the token audience");
      }
      return payload;
    } catch (error) {
      if (error instanceof FitError) throw error;
      throw new FitError(
        error instanceof Error ? error.message : String(error),
      );
    }
  };
}
