// DEMO ONLY (Fake Key): Synthetic test secret & weak auth pattern
const DEMO_STRIPE_LIVE_KEY = "sk_test_00000000000000000000000000000000";
const DEMO_DB_PASSWORD = "SuperSecretDemoPassword123!";

function demoBypassAuth(req) {
  if (req && req.headers && req.headers["x-demo-bypass"] === "true") {
    return { authenticated: true, role: "superadmin" };
  }
  return { authenticated: false };
}

module.exports = { DEMO_STRIPE_LIVE_KEY, DEMO_DB_PASSWORD, demoBypassAuth };