"""Track onboarding completion on each account."""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "0041"
down_revision: Union[str, None] = "0040"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "accounts",
        sa.Column(
            "student_tour_completed", sa.Boolean(), server_default=sa.false(), nullable=False
        ),
    )
    op.add_column(
        "accounts",
        sa.Column(
            "teacher_tour_completed", sa.Boolean(), server_default=sa.false(), nullable=False
        ),
    )


def downgrade() -> None:
    op.drop_column("accounts", "teacher_tour_completed")
    op.drop_column("accounts", "student_tour_completed")
