---
id: kyc-approved-transfer
flow: kyc
tags: fintech, kyc, smoke
---
# An approved customer can send money up to the limit

## Preconditions

- A signed-in user has not passed KYC

## Steps

1. Open identity checks
2. Submit the sandbox approved document (data: kyc.approvedDoc)
3. Send 250.00
4. Send 1,000.01

## Expectations

- The check is approved
- The 250.00 transfer works and the balance drops
- The transfer over the 1,000.00 limit is refused
