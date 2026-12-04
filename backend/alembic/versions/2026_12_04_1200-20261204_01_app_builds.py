"""Record app versions reported by EAS builds.

Revision ID: 20261204_01
Revises: 20261203_02
"""

import sqlalchemy as sa

from alembic import op

revision = "20261204_01"
down_revision = "20261203_02"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "app_builds",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("platform", sa.String(length=16), nullable=False),
        sa.Column("version", sa.String(length=32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("platform", "version", name="uq_app_build_version"),
    )


def downgrade() -> None:
    op.drop_table("app_builds")
