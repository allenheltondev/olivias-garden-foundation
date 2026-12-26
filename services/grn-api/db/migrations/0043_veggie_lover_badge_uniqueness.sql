-- Each Veggie Lover tier is a single award per account, even when concurrent
-- profile refreshes evaluate the same grower.

create unique index if not exists idx_badge_award_veggie_lover_once
  on badge_award_audit (user_id, badge_key)
  where badge_key like 'veggie_lover_%';
