> For the Neon-backed app, use the [Neon login roster](neon/README.md). The original native fixture uses a separate set of logins.

# Local test account logins

Open http://localhost:3000/login. Use the full email address as the username.

Use the private credentials for this native PostgreSQL database. See the [native fixture setup](../../docs/feature-testing.md#original-native-setup).

| Login email | Permission role | Second factor | Test purpose |
| --- | --- | --- | --- |
| business-tester@greenlink.demo | customer | None | Everyday business banking, payments, schedules, statements and assistant |
| recipient-tester@greenlink.demo | customer | None | Receive transfers and verify business/account isolation |
| pending-tester@greenlink.demo | customer | None | Restricted legacy business and blocked financial actions |
| rejected-tester@greenlink.demo | customer | None | Rejected legacy business and blocked financial actions |
| profile-tester@greenlink.demo | customer | None | Missing business-profile access restrictions |
| empty-tester@greenlink.demo | customer | None | Zero balance, insufficient funds and failed scheduled instruction |
| staff-tester@greenlink.demo | admin | None | Bank operations, payment reviews, fraud rules and monitoring |
| reviewer-tester@greenlink.demo | admin | None | Independent approve/reject decisions and fraud-rule audit |
| maker-tester@greenlink.demo | admin | None | Administrator payment maker; own held payment cannot be self-approved |
| mfa-tester@greenlink.demo | customer | Authenticator or unused recovery code | Authenticator login, recovery codes and profile security |
| bankops@greenlink.demo | admin | None | Existing bank operations administrator |

The local `FEATURE-TESTING.md` guide contains MFA enrollment and recovery information for the native fixture. Run `npm run test:accounts:otp` to get its current development code.
