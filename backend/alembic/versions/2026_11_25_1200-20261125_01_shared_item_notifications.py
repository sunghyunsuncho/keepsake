"""shared_album_members: new photo notifications (per album switch and how far they went)

Revision ID: 20261125_01
Revises: 20261115_02
Create Date: 2026-11-25 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "20261125_01"
down_revision: str | Sequence[str] | None = "20261115_02"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "shared_album_members",
        sa.Column("notify_new_items", sa.Boolean(), server_default=sa.true(), nullable=False),
    )
    op.add_column(
        "shared_album_members",
        sa.Column("notified_item_seq", sa.BigInteger(), server_default="0", nullable=False),
    )
    # 이미 있던 사진은 알리지 않는다. 지금부터 담는 사진만 알린다.
    op.execute(
        "UPDATE shared_album_members AS m SET notified_item_seq = a.item_seq "
        "FROM shared_albums AS a WHERE a.id = m.album_id"
    )


def downgrade() -> None:
    op.drop_column("shared_album_members", "notified_item_seq")
    op.drop_column("shared_album_members", "notify_new_items")
