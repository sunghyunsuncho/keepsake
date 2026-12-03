"""Remember Play pre-launch test devices.

Revision ID: 20261203_02
Revises: 20261203_01
"""

import sqlalchemy as sa

from alembic import op

revision = "20261203_02"
down_revision = "20261203_01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("store_test_device", sa.Boolean(), server_default=sa.false(), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("users", "store_test_device")
