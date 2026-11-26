---
id: kyc-manual-review
flow: kyc
tags: fintech, kyc
---
# A manual review blocks transfers until the vendor decides

## Preconditions

- A signed-in user has not passed KYC

## Steps

1. Submit the sandbox review document (data: kyc.reviewDoc)
2. Try to send money
3. Let the sandbox approve the review
4. Send money again

## Expectations

- The check shows that it is in review
- The first transfer is refused
- After approval the second transfer works
