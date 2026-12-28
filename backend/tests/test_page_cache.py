"""index.html is asked for again on every visit, or a browser keeps showing the old site after a
release (deploy/stage/nginx.conf.template). The hashed files it names keep the browser's caching."""

from pathlib import Path
import re

import pytest

TEMPLATE = Path(__file__).resolve().parents[2] / "deploy" / "stage" / "nginx.conf.template"


def _directives() -> str:
    if not TEMPLATE.exists():
        pytest.skip(f"{TEMPLATE} is not part of this checkout")
    return re.sub(r"^\s*#.*$", "", TEMPLATE.read_text(encoding="utf-8"), flags=re.MULTILINE)


def test_only_the_page_itself_is_revalidated_every_time():
    text = _directives()
    [page] = re.findall(r"location = /index\.html \{([^{}]*)\}", text)
    assert 'add_header Cache-Control "no-cache";' in page
    # Nowhere else: at server level it would reach the assets too.
    assert text.count("Cache-Control") == 1


def test_every_other_address_of_the_page_goes_through_that_location():
    # Without =404 or a named location, try_files ends in an internal redirect to /index.html.
    [root] = re.findall(r"location / \{([^{}]*)\}", _directives())
    assert "try_files $uri $uri/ /index.html;" in root
