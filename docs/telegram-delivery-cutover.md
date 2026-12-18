# Telegram delivery cutover

Personal alerts use the existing notification identity (chain, transaction, log
and notification type for indexed events). Do not deduplicate by amount, text,
chat or transaction alone. Two different logs in one transaction may both be
payable. The payment engine and indexer are unchanged.

## Before switching versions

- Arrange a notification-consumer cutover without a mixed-version interval.
  Drain/stop the old delivery loops and exclude the admin queue-processing
  endpoint from use during the switch. An old process may already have read a
  queued row and can still send it without honoring a new worker's claim.
  Do not clear the queue, reset notifications, or replay financial events.
- Review the existing queued retry count and any rows with a non-null sentAt.
  Older retries with no proof of rejection are intentionally held for review.
  The new personal queue uses the existing MongoDB _id index; no data rewrite
  or new unique-index build is required.

## What to verify

- Confirm all senders run the same new build before allowing manual drains.
  Observe a naturally occurring notification: a confirmed send has a sentAt
  and telegramMessageId. Two distinct logs may legitimately have two IDs.
- The admin notification health response includes deliveryNeedsReview:
  uncertain deliveries and sends left in progress more than five minutes.
  Inspect the admin delivery-attempt list for uncertain and sending rows.
- A transport timeout, malformed acknowledgment or server error cannot prove
  non-delivery. Never automatically reset these rows to queued. Do not resend
  solely because lastDeliveredAt did not update, or because a worker restarted.
  A confirmed Telegram rate-limit rejection can be retried after its deadline;
  a permanent rejection is recorded as failed.
- A worker crash after claiming an alert but before sending it may leave an
  undelivered alert held for review. The in-app notification remains available.
  This is an at-most-once delivery policy, not a guarantee of receipt.
- If a rollback is needed, pause delivery and inspect queued/uncertain work
  before enabling any old sender. Do not downgrade an active queue in place.
