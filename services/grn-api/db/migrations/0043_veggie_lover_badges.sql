-- Ensure each Veggie Lover tier remains single-award per account (backfill-safe reruns).

create unique index if not exists idx_badge_award_veggie_lover_once
  on badge_award_audit(user_id, badge_key)
  where badge_key in ('veggie_lover_bronze', 'veggie_lover_silver', 'veggie_lover_gold');
