{{ config(materialized='table') }}

select
    o.id,
    o.plan_tier,
    o.billing_email as customer_contact,
    count(u.id) as user_count
from {{ ref('stg_organizations') }} o
left join {{ ref('stg_users') }} u
    on u.organization_id = o.id
group by 1, 2, 3
