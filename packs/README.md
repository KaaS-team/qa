# Industry packs

Ready-made plain-English tests for three kinds of product. Each pack has the same layout.

| Path | What it holds |
| --- | --- |
| `<pack>/tests/*.qa.md` | The tests, in the format `kaas-qa` compiles to Playwright specs |
| `<pack>/data.json` | Named data sets with per-environment overrides, used as `(data: set.key)` |
| `<pack>/fixture/` | A small in-memory app the gate runs the tests against, with no browser and no model |
| `<pack>/evals/*.json` | One scripted scenario per test. It proves the test's intent against the fixture |

## Packs

- `ecommerce`: cart totals, promo then voucher order, 3-D Secure with Stripe test cards, declined and expired cards, gift cards, tax and shipping for US-CA, DE and GB, abandoned cart reminders.
- `saas`: sign-up and verification, invites, roles, seat limits, billing upgrade and downgrade.
- `fintech`: authenticator app MFA, recovery codes, lockout, passkeys with a virtual authenticator, sandbox KYC and transfer limits.

## Pricing order in the ecommerce fixture

Promo, then voucher, then shipping, then tax, then gift card. Shipping is free when the amount after the promo reaches the regional threshold. US-CA taxes goods only. DE and GB tax goods and shipping.

## Use a pack against your own app

Copy the `.qa.md` files and `data.json` into your repo and change the data to match your app. The fixture and evals stay here as the reference for what each test expects.

The passkey tests assume a virtual authenticator in the browser. In Playwright, add one with the CDP `WebAuthn.addVirtualAuthenticator` command. The fixture checks a simplified signature so the evals can run without a browser.

## Add or change a test

Add the `.qa.md` file and an eval with the same `id`. `test/packs.test.ts` fails when a test has no eval, a data reference does not resolve, or an eval fails on the fixture.
