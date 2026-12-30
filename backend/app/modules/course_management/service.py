"""Public entry point of the course_management module.

Other modules (solo_activity) read activities and enrollments through these names, not through the
internal files.
"""

from app.modules.course_management import course_rows, labels, practice, translating, translations
from app.modules.course_management import translation_state
from app.modules.course_management.activities import (  # noqa: F401
    current_revision as current_revision,
    delete as delete_activity,
    get_activity as get_activity,
    lock_current_revision as lock_current_revision,
)
from app.modules.course_management.enrollment import existing as existing_enrollment  # noqa: F401
from app.modules.course_management.enrollment import locked as locked_enrollment  # noqa: F401
from app.modules.course_management.practice import (  # noqa: F401
    BANK_PATH as PRACTICE_BANK_PATH,
    BankItem as BankItem,
    BankText as BankText,
    bank as practice_bank,
    bank_item as practice_bank_item,
    bank_match as practice_bank_match,
    install_bank as install_practice_bank,
    check_settings as check_practice_settings,
    practice_owner as practice_owner,
    lock_practice_owner as lock_practice_owner,
    practice_course as practice_course,
    ensure_practice_course as ensure_practice_course,
    create_practice_activity as create_practice_activity,
    create_private_activity as create_private_activity,
    lock_practice_course as lock_practice_course,
    practice_activities as practice_activities,
    display_title as practice_display_title,
)
from app.modules.course_management.teacher_bank import get as teacher_bank_item  # noqa: F401
from app.modules.course_management import materials as _materials
from app.modules.course_management import site_translating as _site
from app.modules.course_management.draft_materials import (  # noqa: F401
    original_urls as original_urls,
    outlet as outlet,
    outlet_names as outlet_names,
    same_page_key as same_page_key,
)

# None for a deleted course; with a lock, held until the transaction ends.
live_course = course_rows.live
practice_daily_limit = practice.daily_limit
# 查一查 matches a student's search against the words of the teacher's visible materials.
visible_material_texts = _materials.visible_texts
# A page 查一查 found, read for the student on the site.
read_found_page = _materials.read_page
# 先試一次 from 新增活動: the editor's materials, copied onto the 試答 activity.
trial_materials = _materials.trial_materials
copy_materials_for_trial = _materials.copy_for_trial
# 先試一次 again: the unfinished 試答 is gone back to only with the same materials, for a day.
trial_material_ids = _materials.of_trial
same_materials_as_trial = _materials.same_as_trial
TRIAL_SECONDS = _materials.TRIAL_SECONDS
# The background sweep: ended activities' materials, old 試答 copies, rows never attached.
purge_materials = _materials.purge
# Private course kinds: a student's 我的對話, a teacher's 試答 (先試一次).
PRACTICE_DIALOGUE = practice.DIALOGUE
PRACTICE_TRIAL = practice.TRIAL
practice_day_bounds = practice.day_bounds
# What a reader in another language is shown instead of the teacher's own words.
translated = translations.one
translated_many = translations.localized
start_reading_translation = translations.start_reading
reading_translation = translations.reading
translation_being_written = translation_state.being_written
reads_original = translation_state.reads_original
TRANSLATION_ACTIVITY = translations.ACTIVITY
TRANSLATION_COURSE = translations.COURSE
translation_bindings = translating.bindings_of
# The site's own words (an announcement), translated ahead of its readers by the 系統 AI.
TRANSLATION_ANNOUNCEMENT = translations.ANNOUNCEMENT
site_translation_available = _site.available
site_translation_due = _site.is_due
prepare_site_translation = _site.prepare
run_site_translation = _site.run
discard_translations = _site.discard
translation_limit = translating.limit
# 先試一次: the question in the teacher's language, translated before its activity exists.
QuestionTranslation = translating.Question
QuestionResults = translating.QuestionResults
prepare_question_translation = translating.prepare_question
write_question_translation = translating.write_question
keep_question_translation = translating.keep_question
# The names of an activity's stances and reasons in the teacher's language (the analysis page).
LabelBatch = labels.LabelBatch
Label = labels.Label
read_labels = labels.read
claim_labels = labels.claim
finish_labels = labels.finish
