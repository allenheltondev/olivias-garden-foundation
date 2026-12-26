-- Keep each Flower Power tier single-award per account, including when two
-- derived-profile refreshes for the same user run at once.

create unique index if not exists idx_badge_award_flower_power_once
  on badge_award_audit(user_id, badge_key)
  where badge_key in ('flower_power_bronze', 'flower_power_silver', 'flower_power_gold');
