-- Keep each Veggie Lover tier single-award per account under concurrent refreshes.

create unique index if not exists idx_badge_award_veggie_lover_once
  on badge_award_audit(user_id, badge_key)
  where badge_key in ('veggie_lover_bronze', 'veggie_lover_silver', 'veggie_lover_gold');
