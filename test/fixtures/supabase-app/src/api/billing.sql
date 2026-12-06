-- Query used by the support tool. This file should be scanned for code refs.
SELECT id, email, phone_number
FROM users
WHERE organization_id = $1;

UPDATE organizations
SET plan_tier = 'PRO'
WHERE billing_email = $1;
