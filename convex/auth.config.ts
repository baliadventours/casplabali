// Configure Convex JWT / OIDC authentication provider here.
// When using Clerk, Auth0, Firebase Auth OIDC, or Google Sign-In, set the
// corresponding domain & applicationID in your Convex Dashboard Environment Variables:
//   npx convex env set CONVEX_AUTH_DOMAIN "https://securetoken.google.com/<firebase-project-id>"
//   npx convex env set CONVEX_AUTH_APP_ID "<firebase-project-id>"
//
// See CLOUDFLARE_CONVEX_INSTALLATION_GUIDE.md for complete provider instructions.

const domain = process.env.CONVEX_AUTH_DOMAIN || '';
const applicationID = process.env.CONVEX_AUTH_APP_ID || '';

export default {
  providers: domain && applicationID
    ? [
        {
          domain,
          applicationID,
        },
      ]
    : [],
};
