# Facilitator guide

[README](../README.md) | [Exercises](workshop.md) | [Solutions](solutions.md)

## Before invitations

- Audience: developers familiar with JavaScript, HTTP and basic SQL.
- Outcomes: explain trust boundaries, demonstrate two-user isolation, inspect a
  transaction, correlate an error and clean up deliberately.
- Plan 60 minutes **after setup**; allow a separate 30-60 minute local setup
  clinic. Cloud registration/provisioning/capacity has no guaranteed duration.
- Offer local PostgreSQL for learners without approved HorizonDB capacity.
  Both tracks still use real Entra identity; local tests are not Azure evidence.
- Use a dedicated test tenant/app where approved; never ask attendees to share tokens.
- Agree who owns each resource group, costs, notes and cleanup deadline.

## Day-before rehearsal

1. Follow [release rehearsal](public-release.md#clean-clone-rehearsal).
2. Run doctor/tests; provision Azure only with approved context and budget.
3. Confirm both real test accounts can consent/sign in in separate profiles.
4. For Azure SQL exercises, arrange an approved VNet-connected workstation with
   `psql`, trusted CA and resolved private DNS, such as an existing approved
   VPN/ExpressRoute route or a separately approved private workstation.
   The template does not deploy VPN, Bastion or a query workstation; those may
   cost extra. Cloud Shell/public laptops do not automatically reach the DB.
5. Verify the PostgreSQL endpoint resolves privately and certificate validation
   succeeds. Never enable public access or disable TLS as a teaching shortcut.
6. Prepare synthetic notes; run SQL seed/transactions/analytics once.
7. Verify request logs; prewarm the app before the clock starts.

## Facilitation

At each workshop checkpoint, ask learners to predict the result **before**
running the action. Give hints first, then link the solutions. Pair participants
without a second account with an approved facilitator-controlled test account;
do not share credentials. Do not treat missing access as permission to use a
different tenant, subscription or public database.

If capacity/auth/network fails, switch to a previously validated local track
or the explicitly labeled fixture demo. Do not claim the Azure objectives were
completed. Reserve the final minutes for learning checks and cleanup ownership.

## End-of-session evidence

Record only commit/version, synthetic outcomes, pass/fail/not-run, blockers and
cleanup status. No attendee identities, tokens or note contents in public issues.
Use [cost/cleanup verification](costs.md#cleanup-evidence), then ask one new
participant to report setup friction for the next iteration.
