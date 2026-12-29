"""index.html is asked for again on every visit, or a browser keeps showing the old site after a
release (deploy/stage/nginx.conf.template). The hashed files it names are cached for good."""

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
    # Nowhere else but the hashed files: at server level it would reach everything.
    assert text.count("Cache-Control") == 2


def test_hashed_assets_are_cached_for_good_and_a_missing_one_is_not():
    [assets] = re.findall(r"location /assets/ \{([^{}]*)\}", _directives())
    assert 'add_header Cache-Control "public, max-age=31536000, immutable";' in assets
    # No fallback to index.html under a name that would then be kept for a year, and no
    # `always`, which would put the header on the 404 too.
    assert "try_files $uri =404;" in assets
    assert "always" not in assets


def test_every_other_address_of_the_page_goes_through_that_location():
    # Without =404 or a named location, try_files ends in an internal redirect to /index.html.
    [root] = re.findall(r"location / \{([^{}]*)\}", _directives())
    assert "try_files $uri $uri/ /index.html;" in root
