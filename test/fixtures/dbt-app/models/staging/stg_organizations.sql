with source as (
    select * from {{ source('app_db', 'organizations') }}
)

select
    id,
    plan_tier,
    billing_email
from source
