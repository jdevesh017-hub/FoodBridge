# FoodBridge production roadmap

FoodBridge currently serves as a college and portfolio project. This list records work to revisit before a public launch. It does not change the demo or staging setup.

## Before accepting real donations

- **Deployment and recovery.** Check the target project and migration history, back up the database, rehearse a restore, and review the migration plan on staging. Keep privileged keys out of the frontend. Apply production migrations only with separate approval.
- **Access and privacy.** Repeat the role and account isolation tests after policy changes. Define who can verify organizations, how long contact details and receipts are retained, and how users request deletion. Decide whether small public impact totals should be delayed or grouped to reduce the risk of identifying individual deliveries.
- **Food handovers.** Have a qualified local reviewer validate safety guidance and the handling of disputes, rejected pickups and missed deadlines. Agree on who responds to a reported issue.
- **Reliability.** Confirm the approved map configuration and fallback in a deployed browser. Resolve the Phase 10C race test by checking the final donation, reservation and assignment states for each allowed transaction order. Keep the rule that pickup prevents release.

## When usage justifies it

- Measure dashboard load time and database query plans with realistic account histories. Move additional calculations to SQL only if page volume or the need for a single consistent snapshot warrants it.
- Add explicit receipt-to-request allocations only if NGOs need verified fulfilment for individual requests. Current coverage compares category totals.
- Revisit the forecasting window and illustrative meal and emissions factors with partner data. Keep estimates distinct from measured outcomes.
- Track failed handovers and slow requests using minimal, redacted diagnostics. Add alerts once someone is responsible for responding to them.
