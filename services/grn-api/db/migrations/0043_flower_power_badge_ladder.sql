-- Flower Power badge ladder: each tier is awarded at most once per user.
create unique index if not exists idx_badge_award_flower_power_once
  on badge_award_audit(user_id, badge_key)
  where badge_key like 'flower_power_%';
