"""平行跑測試（pytest-xdist）時，每個 worker 各用一個 *_test 資料庫。

共用同一個資料庫時，一個 worker 的 drop_all 會刪掉另一個 worker 正在用的表。
"""

from tests.conftest import _worker_database_url

BASE = "postgresql+psycopg://socrates:pw@localhost:5432/socrates"


def test_without_a_worker_the_database_is_the_usual_test_database():
    assert _worker_database_url(BASE, None) == f"{BASE}_test"
    assert _worker_database_url(f"{BASE}_test", None) == f"{BASE}_test"


def test_each_worker_gets_its_own_test_database():
    assert _worker_database_url(BASE, "gw1") == f"{BASE}_gw1_test"
    assert _worker_database_url(f"{BASE}_test", "gw1") == f"{BASE}_gw1_test"
    assert _worker_database_url(BASE, "gw0") != _worker_database_url(BASE, "gw1")
