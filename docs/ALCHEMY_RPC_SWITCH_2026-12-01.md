# Production Alchemy RPC switch - 2026-12-01

## Approved scope

Replace the existing production HTTP and WebSocket RPC endpoints with Polygon
mainnet Alchemy endpoints. No QuickNode fallback. Preserve all other environment
settings, contracts, ABIs, financial rules, NFT schedules, signer settings,
database credentials and existing user changes. Do not resume suspended staging
services. Event-driven indexing remains enabled; periodic polling stays disabled.

## Recovery changes

- Recognize Alchemy's monthly capacity error, including ethers HTTP error bodies.
- Respect a sole provider's quota cooldown instead of immediately retrying the
  exhausted endpoint. Release concurrency slots even when provider selection fails.
- Retry failed or incomplete F-Freedom confirmed catch-up with coalesced, capped
  backoff. Queue overflow and event-save failure request confirmed recovery.
- Keep the failed event's block boundary until confirmations permit recovery.
- Retry failed Freedom Plus catch-up, including startup and a busy existing pass.
- Cancel pending recovery on shutdown. Healthy idle services do not acquire a new
  periodic scanner. Checkpoint persistence and event projections are unchanged.
- Wait through quota cooldown on shared WebSocket reconnect; do not reset reconnect
  backoff merely because a transport handshake succeeded.
- Do not repeatedly retry a deterministic historical log decoding failure as if
  it were an RPC outage. Report it as blocked; do not skip the log or change its
  checkpoint. The already-documented November 19 registration repair-event decoder
  issue is separate and remains outside this RPC-only rollout.

## Validation

The original code failed ten of twelve initial isolated regression cases. The
corrected code passes eighteen isolated cases, including recovery completion,
failure backoff, shutdown, concurrent recovery requests and checkpoint leases.
The full backend suite passed 127 tests with the isolated recovery cases expanded
under Node's experimental VM-module test runner (110 top-level tests otherwise).
Tests use synthetic RPC/database collaborators and cannot broadcast transactions.

Six bounded live Alchemy HTTP reads verified chain ID 137, deployed registration
code, an owner read, and both indexers' 100-block log filters (including a combined
sixteen-address Freedom Plus filter). The sampled ranges contained no matching
events; this proves request compatibility, not new event ingestion. WebSocket
connection, mainnet identity, new-head delivery, contract-log subscription and
unsubscribe were independently verified before rollout.

## Deployment controls

Render: individually update only RPC_URL_1, RPC_URL_2, WS_RPC_URL_1 and WS_RPC_URL_2
on the two active production services. Duplicate endpoint slots are deduplicated
by existing configuration. They are not independent redundancy.

Vercel: change only production VITE_RPC_URL in the project bound to
www.finfreedomnetwork.io. Rebuild the existing production deployment source, not
the local frontend working tree. Preserve all other variables and project settings.

Sanitized before/after evidence belongs in
audits/ffn-rpc-infrastructure-audit/evidence. Do not record credentials there.
Confirm deployed commits, health, database connectivity, worker subscriptions,
recovery logs and the public bundle before reporting the switch complete.

## Limits and rollback

Alchemy-only has no independent provider failover. A provider/account outage can
delay reads, indexing and scheduled jobs; recovery does not manufacture data or
make an unavailable provider available. No tests justify a guarantee of all
future transaction outcomes or provider billing balances.

If the code rollout fails, redeploy the previous backend commit with the approved
Alchemy endpoints retained. Do not restore an unavailable QuickNode endpoint or
change unrelated settings. A frontend rollback must not silently restore an old
QuickNode-containing bundle; inspect its compiled endpoint before promotion.
