-- Each Flower Power tier is awarded once per account (safe under concurrent refreshes).

create unique index if not exists idx_badge_award_flower_power_once
  on badge_award_audit(user_id, badge_key)
  where badge_key in ('flower_power_bronze', 'flower_power_silver', 'flower_power_gold');
