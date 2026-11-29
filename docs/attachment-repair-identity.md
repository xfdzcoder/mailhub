# Attachment repair reservation identity

Issue #88 adds an inactive, additive foundation to the existing reservation
journal. No application creates REPAIR reservations yet. Current writers continue
to omit the new arguments, receiving `purpose = CREATE`, SQL NULL target and SQL
NULL snapshot. Operation-key uniqueness, owner/object identity, revision fencing,
state, byte accounting and expiry behavior are unchanged. No attachment path,
reference or file is migrated; no recovery worker or repair publication is enabled.

`targetAttachmentId` is a nullable UUID retained as journal evidence, deliberately
without an attachment, email or account foreign key or cascading relation.
`repairSnapshot` is nullable JSONB. SQL constraints allow only CREATE and REPAIR:

- CREATE requires SQL NULL for both target and snapshot.
- REPAIR requires a target UUID and a non-null JSON object. SQL NULL, JSON `null`,
  strings, numbers, booleans and arrays are rejected.

The target/purpose/state index supports bounded target lookups. It is not unique:
multiple historical attempts may refer to the same target. Operation keys retain
their existing global uniqueness.

Object-shape validation in SQL is **not complete source/content validation** and
does not enable safe repair. Even an empty object passes this schema constraint.
A future repair API must define and validate a versioned immutable preparation
snapshot, bind it to operation/owner/object/target identity, and prevent mutation
or operation-key reuse with different evidence. The snapshot will capture provider
source identity and expected prior path/reference; it must not contain credentials,
message bodies or arbitrary external payloads. That API must also implement guarded
reference replacement, generation/ownership fencing and safe publication. Existing
commit APIs create references and are not repair APIs. This migration alone does
not enforce snapshot immutability or its version/content contract.

## Compatibility and rollback

Older application versions ignore the additive columns and may continue CREATE
inserts without new arguments at this inactive stage. Before any future activation,
review mixed-version writer behavior and the publication protocol separately.
Production rollback must retain populated evidence: roll back application code
while leaving these columns, constraints and index in place. Do not drop populated
repair identity or edit an applied migration. Any later destructive schema change
requires its own evidence-preservation plan. The verification fixture exercises
column removal only inside a rolled-back transaction in its disposable schema;
it is not a production rollback procedure.

## Isolated verification

Use only a disposable loopback PostgreSQL database whose name ends in `_test`:

```sh
ATTACHMENT_IDENTITY_TEST_DATABASE_URL=postgresql://user:password@127.0.0.1:55449/mailhub_identity_test \
  node scripts/ci/attachment-repair-identity.mjs
```

The fixture uses uniquely named temporary schemas and removes only those schemas.
It deploys all migrations fresh, and separately deploys all prior migrations,
inserts synthetic legacy data, then deploys the new migration. Both paths repeat
`migrate deploy`. It verifies all reservation states, shared references, unchanged
IDs/owners/paths/bytes/revisions/states/expiry and synthetic file bytes; defaults,
old-style inserts, invalid purpose/metadata including JSON null, uniqueness,
account-deletion evidence retention and old application projections. Files and
schemas are removed afterwards. It refuses connection options and non-loopback or
non-`_test` databases. Never point it at operator data.

Existing browser, source security, runtime image, migration image and release gates
remain required without exceptions. This database-only change has no visible UI
state and needs no visual preview.

### Validation recorded for #88

Executed with Node 24.22.3, an isolated loopback PostgreSQL 19.0 cluster and
private Redis 8.12.0 instances:

- Fresh and legacy-upgrade fixture passed, including repeat deploy and the
  transactional rollback/compatibility check. Public-schema migrate deploy also
  passed twice, with no pending migrations on repetition.
- Prisma generate/validate, ESLint, TypeScript and production build passed.
- Full tests with disposable PostgreSQL/Redis enabled passed: 995 Jest tests,
  13 other opt-in tests skipped, plus three tooling compatibility tests. This
  includes the existing durable-accounting and Redis-admission suites. Initial
  resource-contended runs failed timed HTTPS/Redis cleanup assertions; the complete
  rerun passed without source or test changes.
- The separate disposable PostgreSQL/Redis restart fixture passed (one test).
- Source security scan passed: 989 packages, zero unaccepted vulnerabilities,
  zero secrets. Fourteen scanner/policy tests passed.
- Browser tests were attempted after installing Chromium, but all four were
  blocked at browser launch by missing `libglib-2.0.so.0`. Container smoke was
  blocked by missing Docker; runtime/migrate scans could not inspect their images
  without a Docker daemon. These gates still need to pass in CI; no exclusions,
  policy changes or release-gate exceptions were added.

Only synthetic fixtures and disposable local services were used. No deployment,
operator database or operator service was accessed.
