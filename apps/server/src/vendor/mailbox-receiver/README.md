# Gateway reference mailbox receiver

Vendored from the image gateway's `clients/mailbox-receiver-node/src/index.ts`
on 2026-10-09, gateway commit `733f74f50ca23bab52c0600353b18ce2d3a74eb0`.
Original SHA-256: `cc1e2c4751534fd2f6b8e6a86dfcf4ad79d112c1a5eb6b870e430b5024d6459c`.
Only formatting is changed. This includes the 35-second poll timeout fix.
Refresh from the reference source when the gateway contract changes, and run
the gateway conformance harness using `apps/server/test/mailboxConformance.ts`.
