# FFN Wrap member preview

This is an operator task for Polygon edition `ffn-2026-137-99230984-v1`,
not a web endpoint or startup job. It does not deploy or enable sign-in.

1. In FFN-controlled MongoDB Atlas, provision the collection
   `ffn_wrap_review.journey2026snapshots` on a transaction-capable cluster.
   Create a reader with only `find` and a separate importer with only `find`
   and `insert` on that collection. Do not grant either identity production access.
2. Provide both SRV URIs via the private operator environment:
   `JOURNEY_2026_REVIEW_READ_URI` and `JOURNEY_2026_REVIEW_WRITE_URI`.
   Both must select `/ffn_wrap_review` on the same cluster. Use approved network
   access for the operator and preview runtime. Never send the URIs in chat.
   Only the reader belongs in the isolated Vercel project's Preview settings.
3. From the FFN operations workspace, run
   `node audits/journey-2026-accuracy/population-gate.cjs --preflight-member-preview`.
   This authenticates both identities and checks their actual privileges; it neither
   writes rows nor uses Polygon RPC.
4. Once preflight passes, run
   `node audits/journey-2026-accuracy/population-gate.cjs --verify-wrap --apply-member-preview`.
   This regenerates the private rows in memory from the fixed cutoff and runs the
   existing evidence and schema checks before importing. The original dry run and
   four-founder export are not substitutes for this step.
5. Require `memberPreview.verifiedByReader: 718` in the resulting aggregate report.
   Existing identical rows are accepted. A conflict aborts instead of overwriting.
   If the independent read fails after commit, keep testing closed and reconcile;
   do not delete data or enable the service based on the writer's count alone.
   Retire the temporary importer after verification.

The design-only share is not a wallet-enabled build. Resolve the actual wallet
provider warning, confirm the final protected hostname with the Reown project
owner, and test that hosted build with a consenting non-founder before inviting
members to sign. No changes to production or to wallet security protections are
part of the import.
