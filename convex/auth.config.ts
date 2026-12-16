// Authentication is handled natively via Convex (`convex/auth.ts` + `auth_sessions`).
// External OIDC providers are intentionally empty so `convex deploy` never depends
// on external Firebase Auth domains.

export default {
  providers: [],
};
