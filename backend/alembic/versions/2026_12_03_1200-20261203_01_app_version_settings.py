"""add app minimum-version settings

Revision ID: 20261203_01
Revises: 20261125_01
Create Date: 2026-12-03 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "20261203_01"
down_revision: str | Sequence[str] | None = "20261125_01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "app_version_settings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("minimum_ios_version", sa.String(length=32), nullable=True),
        sa.Column("minimum_android_version", sa.String(length=32), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )


def downgrade() -> None:
    op.drop_table("app_version_settings")
