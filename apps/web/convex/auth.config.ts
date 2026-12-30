import { TOKEN_AUDIENCE, TOKEN_ISSUER } from "./lib/ownerToken";

/** This edition signs its own tokens (ownerSession.ts), with a key the setup step made. */
export default {
  providers: [
    {
      type: "customJwt",
      issuer: TOKEN_ISSUER,
      jwks: process.env.SERVER_TOKEN_JWKS!,
      algorithm: "ES256",
      applicationID: TOKEN_AUDIENCE,
    },
  ],
};
