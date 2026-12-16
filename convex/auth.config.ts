// Configure Convex JWT / OIDC authentication provider.
// Defaults to this app's Firebase Auth OIDC issuer so signed-in sessions
// authenticate seamlessly with Convex queries and mutations.
// Override via:
//   npx convex env set CONVEX_AUTH_DOMAIN "..."
//   npx convex env set CONVEX_AUTH_APP_ID "..."

const domain =
  process.env.CONVEX_AUTH_DOMAIN ||
  'https://securetoken.google.com/gen-lang-client-0692873082';
const applicationID =
  process.env.CONVEX_AUTH_APP_ID || 'gen-lang-client-0692873082';

export default {
  providers: [
    {
      domain,
      applicationID,
    },
  ],
};
