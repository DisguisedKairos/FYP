# Current demo logins - Neon

Updated **26 November 2026**. There are **nine usable logins: one customer for each of eight industries, plus one bank administrator**. The local app at http://localhost:3000 and [the hosted app](https://fyp-greenlink-six.vercel.app) use this Neon database when configured with the current connection settings.

Use the full email as the username. Get the current demo passwords from the project owner through a private channel.

## Industry business demo accounts

| Login email | Permission role | Industry |
| --- | --- | --- |
| `logistics-business@greenlink.demo` | `customer` | Logistics and freight transport |
| `technology-business@greenlink.demo` | `customer` | Technology and software services |
| `manufacturing-business@greenlink.demo` | `customer` | Manufacturing and electronics |
| `wholesale-business@greenlink.demo` | `customer` | Wholesale import and export |
| `hospitality-business@greenlink.demo` | `customer` | Food and hospitality |
| `construction-business@greenlink.demo` | `customer` | Construction and property services |
| `healthcare-business@greenlink.demo` | `customer` | Healthcare and medical supplies |
| `energy-business@greenlink.demo` | `customer` | Renewable energy services |
| `reviewer-tester@greenlink.demo` | `admin` | Bank operations and independent review |

Each industry login owns one business, with its existing operating savings account, liquidity reserve and historical receipts. The administrator handles fraud reviews, fraud rules, customer account review, the daily news fraud check and the AI audit log, and is the only login that receives staff alerts. It is the only account with the administrator role. Customer logins cannot open administrator controls or another company's private records.

On 2 December 2026 the 13 retired feature-testing, sector-portfolio and staff logins were deleted from the hosted database, with everything they owned: businesses, accounts, transactions, schedules, fraud cases, notifications, assistant history and the audit entries about them. The project owner keeps a private backup, and one `operator.accounts_deleted` audit entry records the removal. Apart from these nine logins, the hosted database holds only customer logins created through registration. No records of the nine logins were changed.

## Try the retained accounts

1. Sign in as an industry customer and inspect Overview, Accounts and Activity.
2. Open **Business profile > Customize industry news**, choose operating markets, activities and priorities, then save.
3. Ask **Show current news for my industry and explain what our company should do next.** Verify the business label and dated sources.
4. Test balances, finance downloads, funding checks, charts and payment drafts using this customer's own records.
5. Compare logistics and technology in separate browser profiles for isolation and different industry advice. Use the normal banking forms for authorized synthetic transfers between retained businesses.
6. Use the reviewer login separately for bank operations. Never put passwords, authenticator codes or recovery codes in assistant chat.

See the [current walkthrough](FEATURE-TESTING.md) and [assistant question bank](../../../docs/assistant-testing.md). Historical tester packets keep their original case IDs; use the current identity mapping and mark missing isolated fixtures Blocked.

## Setup and retained history

`npm run demo:industries` prepares the eight industry fixtures on an appropriately configured development database and preserves changed credentials and existing records. The full feature-tour and sector-portfolio seeders are for fresh or isolated fixtures; their historical credential JSON is not the current hosted roster. Do not rerun those seeders to restore retired shared logins.

The original native PostgreSQL fixtures use separate credentials. [Account-retirement instructions](../../../docs/feature-testing.md#retire-an-existing-login) explain the operator preview and apply process. Keep demo credentials in private local files.
