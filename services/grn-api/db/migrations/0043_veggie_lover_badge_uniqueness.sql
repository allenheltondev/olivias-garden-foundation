-- Each Veggie Lover tier is awarded at most once per grower, including when
-- two profile refreshes evaluate the ladder at the same time.
create unique index if not exists idx_badge_award_veggie_lover_once
  on badge_award_audit(user_id, badge_key)
  where badge_key like 'veggie_lover_%';
