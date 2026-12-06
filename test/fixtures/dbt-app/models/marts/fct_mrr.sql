{{ config(materialized='table') }}

select
    organization_id,
    plan_tier,
    user_count
from {{ ref('dim_organizations') }}
