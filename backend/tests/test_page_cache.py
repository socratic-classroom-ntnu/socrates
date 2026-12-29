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


IMMUTABLE = 'add_header Cache-Control "public, max-age=31536000, immutable";'


def _assets() -> str:
    text = _directives()
    start = text.index("location /assets/ {")
    return text[start : text.index("location / {", start)]


def test_only_the_page_itself_is_revalidated_every_time():
    text = _directives()
    [page] = re.findall(r"location = /index\.html \{([^{}]*)\}", text)
    assert 'add_header Cache-Control "no-cache";' in page
    # Nowhere else but the hashed files (/assets/ and its two compressed kinds).
    assert text.count("Cache-Control") == 4
    assert text.count(IMMUTABLE) == 3


def test_hashed_assets_are_cached_for_good_and_a_missing_one_is_not():
    assets = _assets()
    assert assets.count(IMMUTABLE) == 3
    # No fallback to index.html under a name that would then be kept for a year, and no
    # `always`, which would put the header on the 404 too.
    assert assets.count("=404;") == 3
    assert "index.html" not in assets
    assert "always" not in assets


@pytest.mark.parametrize(
    "ending, kind", [(r"\.m?js$", "application/javascript"), (r"\.css$", "text/css")]
)
def test_compressed_copies_go_out_under_the_original_name_and_type(ending, kind):
    [block] = re.findall(
        r"location ~ " + re.escape(ending) + r" \{\s*types \{ \}([^{}]*)\}", _assets()
    )
    assert f"default_type {kind};" in block
    assert "gzip_static on;" in block
    assert "try_files $uri$br_suffix $uri =404;" in block
    assert "add_header Content-Encoding $asset_encoding;" in block
    assert "add_header Vary Accept-Encoding;" in block


def test_a_compressed_copy_cannot_be_asked_for_by_itself():
    assert re.search(r"location ~ \\\.\(br\|gz\)\$ \{\s*return 404;\s*\}", _assets())
    # The copies are only there if the build makes them.
    package = TEMPLATE.parents[2] / "frontend" / "package.json"
    assert "vite build && node tools/compress-assets.mjs" in package.read_text(encoding="utf-8")


def test_every_other_address_of_the_page_goes_through_that_location():
    # Without =404 or a named location, try_files ends in an internal redirect to /index.html.
    [root] = re.findall(r"location / \{([^{}]*)\}", _directives())
    assert "try_files $uri $uri/ /index.html;" in root
