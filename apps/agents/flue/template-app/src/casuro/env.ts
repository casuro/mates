// The platform's variables, read by name so scripts/check-env.mjs can see
// every read. Read at call time, not at import, so `next build` needs none.
export function gatewayEnv() {
  return {
    CASURO_APP_ID: process.env.CASURO_APP_ID,
    CASURO_GATEWAY_SECRET: process.env.CASURO_GATEWAY_SECRET,
    CASURO_SPACE: process.env.CASURO_SPACE,
    CASURO_DEV_VISITOR: process.env.CASURO_DEV_VISITOR,
  };
}

// The space's public address, https://<slug>.<domain> or the preview's,
// set by the platform; unset in local development.
export function appOrigin(): URL | null {
  const value = process.env.CASURO_APP_ORIGIN;
  if (!value) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function platformEnv() {
  return {
    CASURO_PLATFORM_URL: process.env.CASURO_PLATFORM_URL,
    CASURO_APP_TOKEN: process.env.CASURO_APP_TOKEN,
  };
}

export function s3Env() {
  return {
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_REGION: process.env.S3_REGION,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_PREFIX: process.env.S3_PREFIX,
    S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
    S3_SESSION_TOKEN: process.env.S3_SESSION_TOKEN,
  };
}
