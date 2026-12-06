select
    id,
    organization_id,
    email
from {{ source('app_db', 'users') }}
