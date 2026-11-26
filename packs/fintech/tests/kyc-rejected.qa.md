---
id: kyc-rejected
flow: kyc
tags: fintech, kyc, negative
---
# Sandbox KYC rejections give a reason and block transfers

## Preconditions

- A signed-in user has not passed KYC

## Steps

1. Submit the sandbox rejected document (data: kyc.rejectedDoc)
2. Submit the approved document with a date of birth under 18 (data: kyc.minorDob)
3. Submit the approved document from a restricted country (data: kyc.restrictedCountry)
4. Try to send money

## Expectations

- The unreadable document is rejected
- The minor is rejected for age
- The restricted country is rejected
- The transfer is refused until KYC passes
