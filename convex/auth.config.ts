// Configure Convex JWT / OIDC authentication provider.
// Uses this app's public Firebase Auth OIDC issuer (`gen-lang-client-0692873082`)
// so signed-in sessions authenticate seamlessly with Convex queries and
// mutations without requiring extra CONVEX_AUTH_* env vars during `convex deploy`.

export default {
  providers: [
    {
      domain: 'https://securetoken.google.com/gen-lang-client-0692873082',
      applicationID: 'gen-lang-client-0692873082',
    },
  ],
};
