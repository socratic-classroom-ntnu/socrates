"""Where a reply was cut: the part the student heard, from how long its audio played.

The browser only reports how many milliseconds of a reply it played; the backend maps that onto
the reply's transcript in proportion to the audio it sent (24 kHz PCM16, 48 bytes per ms). Pure.
"""

from app.modules.solo_activity import voice_cut

TEXT = "你說不能主動害人，那主動指的是什麼？"  # 18 characters
AUDIO = 48 * 1800  # 1.8 s of audio for the whole reply


def test_half_heard_keeps_the_first_half_and_is_cut():
    assert voice_cut.heard_part(TEXT, AUDIO, 900) == ("你說不能主動害人，", True)


def test_all_heard_is_the_whole_text_and_not_cut():
    assert voice_cut.heard_part(TEXT, AUDIO, 1800) == (TEXT, False)


def test_more_than_the_reply_is_the_whole_text():
    assert voice_cut.heard_part(TEXT, AUDIO, 99_999) == (TEXT, False)


def test_nothing_heard_is_empty_and_cut():
    assert voice_cut.heard_part(TEXT, AUDIO, 0) == ("", True)
    assert voice_cut.heard_part(TEXT, AUDIO, -50) == ("", True)


def test_no_audio_at_all_leaves_the_text_as_it_is():
    assert voice_cut.heard_part(TEXT, 0, 500) == (TEXT, False)
    assert voice_cut.heard_part("", 0, 0) == ("", False)


def test_stored_text_ends_with_the_midline_ellipsis_not_the_sentence_one():
    assert voice_cut.kept("你說不能主動害人，", True) == "你說不能主動害人，⋯"
    assert voice_cut.kept(TEXT, False) == TEXT
    assert voice_cut.kept("", True) == "⋯"
    assert voice_cut.CUT == "⋯" and voice_cut.CUT != "…"


def test_the_reported_time_is_held_to_what_was_sent():
    assert voice_cut.clamp_ms(500, AUDIO) == 500
    assert voice_cut.clamp_ms(99_999, AUDIO) == 1800
    assert voice_cut.clamp_ms(-3, AUDIO) == 0
