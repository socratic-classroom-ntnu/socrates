"""Course, course-join preview and activity routes.

Activity fixed paths (join-preview, join, copy) are registered before the generic /{action}
route so a student join is never mistaken for a teacher transition.
"""

from collections.abc import Callable
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Form, Request, Response

from app.modules.course_management import activities as activity_service
from app.modules.course_management import activity_draft as draft_service
from app.modules.course_management import courses as service
from app.modules.course_management import enrollment
from app.modules.course_management import expansion as expansion_service
from app.modules.course_management import materials as material_service
from app.modules.course_management import teacher_bank, translations
from app.modules.course_management.contracts import (
    ActivityDetailsUpdate,
    ActivityDraft,
    ActivityDraftGenerated,
    ActivityDraftMaterials,
    ActivityJoin,
    ActivityJoinPreview,
    ActivityJoinResult,
    ActivityMaterialLink,
    ActivityMaterialList,
    ActivityMaterialReader,
    ActivityMaterialSelection,
    ActivityMaterialUpload,
    ActivityMaterialView,
    ActivityStudentList,
    ActivityTeacherList,
    ActivityTeacherView,
    ActivityTransition,
    CourseCreate,
    CourseJoin,
    CourseLists,
    CourseStudentView,
    CourseTeacherView,
    CourseUpdate,
    GuestActivityJoin,
    GuestCourseJoin,
    GuestJoinResult,
    JoinPreview,
    PublicActivityPreview,
    PublicJoinPreview,
    TeacherBankItemInput,
    TeacherBankItemList,
    TeacherBankItemView,
    TeacherBankSaveResult,
)
from app.modules.course_management.course_rows import CourseLock
from app.modules.identity_access.contracts import Locale
from app.modules.identity_access.repositories import Account
from app.modules.llm_runtime.contracts import ActivityExpansion
from app.modules.identity_access.service import (
    COOKIE,
    account,
    auth_limit,
    display_name,
    identity,
    set_session_cookie,
)
from app.modules.platform.errors import DomainError
from app.modules.platform.rate_limit import enforce_rate_limit
from app.modules.platform.storage import transaction

router = APIRouter(prefix="/courses", tags=["courses"])
preview_router = APIRouter(prefix="/course-join", tags=["courses"])
activities_router = APIRouter(prefix="/activities", tags=["activities"])
# 個人題庫. /bank is the old group-mode question bank (content_authoring).
teacher_bank_router = APIRouter(prefix="/teacher-bank", tags=["teacher-bank"])


def _join_limit(request: Request, mutation: bool) -> None:
    """Counted in its own transaction: a wrong code raises 404, which would roll the count back."""
    host = request.client.host if request.client else "unknown"
    with transaction() as db:
        current, _ = account(db, request, mutation=mutation, allow_guest=True)
        enforce_rate_limit(db, f"course-join:{current.id}", 20, 60, error_code="RATE_LIMITED")
        # A whole class often shares the school's address; 200/min lets ~40 students retry.
        enforce_rate_limit(db, f"course-join-ip:{host}", 200, 60, error_code="RATE_LIMITED")


def _refuse_signed_in(db, request: Request) -> None:
    """Becoming a guest needs a device that is not signed in. A retry whose first try already
    made the guest, or a student who is logged in, would otherwise get a second account and
    lose the first one's records: ALREADY_SIGNED_IN, and the page continues as that account.
    An expired guest or a stale session counts as signed out."""
    try:
        identity(db, request.cookies.get(COOKIE), verified=False, allow_guest=True)
    except DomainError:
        return
    raise DomainError("ALREADY_SIGNED_IN", 409)


def _teacher_course(db, current, course_id: str, lock: CourseLock | None = None):
    access = service.access_for(db, current, course_id, lock)
    service.select_role(access, "teacher")
    return access.course


@router.get("", response_model=CourseLists)
def course_lists(request: Request):
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        return service.lists(db, current)


@router.post("", response_model=CourseTeacherView, status_code=201)
def create_course(body: CourseCreate, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        service.require_account_role(current, "teacher")
        course = service.create(db, current, body)
        return service.teacher_view(db, course, current.locale)


@router.post("/join", response_model=CourseStudentView)
def join_course(body: CourseJoin, request: Request):
    _join_limit(request, mutation=True)
    with transaction() as db:
        current, _ = account(db, request, mutation=True, allow_guest=True)
        service.require_account_role(current, "student")
        course = enrollment.find_by_code(db, body.code, joining=True)
        row, _ = enrollment.enroll(db, current, course, body.display_name)
        return service.student_view(db, course, row, current.locale)


@preview_router.get("/preview", response_model=JoinPreview)
def preview_join(code: str, request: Request):
    _join_limit(request, mutation=False)
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        course = enrollment.find_by_code(db, code)
        return {
            "course_id": course.id,
            "name": service.localized_name(db, course, current.locale),
            "teacher_name": course.teacher_name,
            "already_enrolled": enrollment.existing(db, current, course) is not None,
            "default_display_name": display_name(current),
            "open_activity_title": service.open_activity_title(
                db, course, activity_service.now(), current.locale
            ),
            "allow_guest": course.allow_guest,
        }


@preview_router.get("/public-preview", response_model=PublicJoinPreview)
def public_preview_join(code: str, request: Request, locale: Locale | None = None):
    enrollment.public_preview_limit(request.client.host if request.client else "unknown")
    with transaction() as db:
        course = enrollment.find_by_code(db, code)
        name = course.name if locale is None else service.localized_name(db, course, locale)
        return {"course_name": name, "allow_guest": course.allow_guest}


@preview_router.post("/guest", response_model=GuestJoinResult)
def guest_join_course(body: GuestCourseJoin, request: Request, response: Response):
    """Become a guest and join the course in one transaction; the cookie only after it commits."""
    auth_limit(request, "guest")
    with transaction() as db:
        _refuse_signed_in(db, request)
        course = enrollment.find_by_code(db, body.code, joining=True)
        token, view = enrollment.join_as_new_guest(db, course, body.nickname, body.locale)
        result = {
            "account": view,
            "course_id": course.id,
            "activity_id": None,
            "activity_status": None,
        }
    set_session_cookie(response, token, guest=True)
    return result


@router.get(
    "/{course_id}",
    response_model=CourseTeacherView | CourseStudentView,
)
def get_course(
    course_id: str,
    request: Request,
    role: Literal["teacher", "student"] | None = None,
):
    with transaction() as db:
        # A guest teaches nothing, so select_role only ever gives a guest the student view.
        current, _ = account(db, request, allow_guest=True)
        access = service.access_for(db, current, course_id)
        selected = service.select_role(access, role)
        if selected == "teacher":
            return service.teacher_view(db, access.course, current.locale)
        assert access.enrollment is not None
        return service.student_view(db, access.course, access.enrollment, current.locale)


@router.patch("/{course_id}", response_model=CourseTeacherView)
def update_course(course_id: str, body: CourseUpdate, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course = _teacher_course(db, current, course_id, "change")
        service.update(course, body)
        return service.teacher_view(db, course, current.locale)


@router.delete("/{course_id}", status_code=204, response_class=Response)
def delete_course(course_id: str, request: Request):
    """Delete the course for everyone; there is no undo. Anyone but its teacher finds no course."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        service.delete(db, _teacher_course(db, current, course_id, "delete"))
    return Response(status_code=204)


@router.post(
    "/{course_id}/activities",
    response_model=ActivityTeacherView,
    status_code=201,
)
def create_activity(course_id: str, body: ActivityDraft, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course = _teacher_course(db, current, course_id, "use")
        activity = activity_service.create_draft(db, course, body)
        # Here, not in create_draft: 我的對話 also calls create_draft for the system account.
        teacher_bank.bank_activity(db, current.id, activity.draft)
        _bank_translations(db, activity)
        return activity_service.teacher_view(db, activity, activity_service.now())


@router.post("/{course_id}/activity-drafts/generate", response_model=ActivityDraftGenerated)
async def generate_activity_draft(
    course_id: str,
    body: Annotated[ActivityDraftMaterials, Form(media_type="multipart/form-data")],
    request: Request,
):
    """AI 出題 on 新增活動: the course's teacher sends files, pasted texts and links, and gets a
    title and scenario for the form. Nothing is stored; the AI is the teacher's own connection."""
    draft = await _generate_draft(
        request, body, lambda db, current: _teacher_course(db, current, course_id)
    )
    # The AI takes a while: a draft for a course deleted meanwhile is not shown.
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        _teacher_course(db, current, course_id)
    return draft


async def _generate_draft(
    request: Request, body: ActivityDraftMaterials, allow: Callable[[Any, Any], object]
) -> ActivityDraftGenerated:
    """Both AI 出題 paths (新增活動 and 個人題庫): ``allow`` checks who may use this one. One rate
    limit for both — the teacher's own connection pays for either. The provider call runs after
    the transaction, so a long search holds no database connection."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        allow(db, current)
        prepared = draft_service.prepare(db, current)
        enforce_rate_limit(db, f"activity-draft:{current.id}", 20, 3600, error_code="RATE_LIMITED")
    return await draft_service.answer(prepared, body.texts, body.urls, body.files)


# ---- 給學生看的資料 ---------------------------------------------------------------------
# A material is made for the course first (新增活動 has no activity yet) and attached when the
# activity is saved (PUT /activities/{id}/materials). Reading a PDF or a link runs outside any
# transaction, so a slow site holds no database connection.


def _material_limit(db, current) -> None:
    enforce_rate_limit(db, f"activity-material:{current.id}", 60, 3600, error_code="RATE_LIMITED")


@router.post(
    "/{course_id}/activity-materials/upload",
    response_model=ActivityMaterialView,
    status_code=201,
)
async def upload_activity_material(
    course_id: str,
    body: Annotated[ActivityMaterialUpload, Form(media_type="multipart/form-data")],
    request: Request,
):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        _teacher_course(db, current, course_id, "use")
        _material_limit(db, current)
    data = await body.file.read(material_service.PDF_LIMIT + 1)
    if len(data) > material_service.PDF_LIMIT:
        raise DomainError("MATERIAL_FILE_TOO_LARGE", 413)
    pages, text = await material_service.read_pdf(data)
    fields = material_service.pdf_fields(body.file.filename or "", pages, text)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course = _teacher_course(db, current, course_id, "use")
        row = material_service.create(db, course, current.id, fields, data)
        return material_service.view(row)


@router.post(
    "/{course_id}/activity-materials/link",
    response_model=ActivityMaterialView,
    status_code=201,
)
async def add_activity_material_link(course_id: str, body: ActivityMaterialLink, request: Request):
    """The server reads the link now: YouTube, a PDF, a page that may be framed, or reader text."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        _teacher_course(db, current, course_id, "use")
        _material_limit(db, current)
    fields, data = await material_service.read_link(body.url)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course = _teacher_course(db, current, course_id, "use")
        row = material_service.create(db, course, current.id, fields, data)
        return material_service.view(row)


@router.get(
    "/{course_id}/activities",
    response_model=ActivityTeacherList | ActivityStudentList,
)
def list_activities(
    course_id: str,
    request: Request,
    role: Literal["teacher", "student"] | None = None,
):
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        access = service.access_for(db, current, course_id)
        selected = service.select_role(access, role)
        at = activity_service.now()
        if selected == "teacher":
            return {
                "role": "teacher",
                "items": activity_service.teacher_cards(
                    db, access.course, at, current.locale or "zh-Hant"
                ),
            }
        cards = activity_service.student_cards(db, access.course, at, current.locale, current.id)
        return {"role": "student", "items": cards}


@router.delete("/{course_id}/students/{enrollment_id}", status_code=204, response_class=Response)
def remove_student(course_id: str, enrollment_id: str, request: Request):
    """Remove a student from the course with every answer of theirs in it; there is no undo."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course = _teacher_course(db, current, course_id, "use")
        enrollment.remove_student(db, course, enrollment_id)
    return Response(status_code=204)


@router.post(
    "/{course_id}/{action}",
    response_model=CourseTeacherView,
)
def transition_course(
    course_id: str,
    action: Literal["rotate_code", "disable_code", "enable_code"],
    request: Request,
):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        course = _teacher_course(db, current, course_id, "change")
        if action == "rotate_code":
            service.rotate_code(db, course)
        elif action == "disable_code":
            if not course.code_enabled:
                raise DomainError("COURSE_ACTION_UNAVAILABLE")
            course.code_enabled = False
        else:
            if course.code_enabled:
                raise DomainError("COURSE_ACTION_UNAVAILABLE")
            course.code_enabled = True
        return service.teacher_view(db, course, current.locale)


def _bank_translations(db, activity) -> None:
    """Every way a question is saved: the built-in bank's come with their translations, no AI."""
    draft = activity.draft
    translations.fill_from_bank(db, activity.id, draft["title"], draft["scenario"])


def _teacher_activity(db, current, activity_id: str, lock: CourseLock | None = None):
    activity = activity_service.get_activity(db, activity_id)
    access = service.access_for(db, current, activity.course_id, lock)
    service.select_role(access, "teacher")
    return activity


@activities_router.get("/{activity_id}/join-preview", response_model=ActivityJoinPreview)
def activity_join_preview(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        activity = activity_service.get_activity(db, activity_id)
        return activity_service.join_preview(db, current, activity, activity_service.now())


@activities_router.get("/{activity_id}/public-preview", response_model=PublicActivityPreview)
def activity_public_preview(activity_id: str, request: Request, locale: Locale | None = None):
    enrollment.public_preview_limit(request.client.host if request.client else "unknown")
    with transaction() as db:
        return activity_service.public_preview(db, activity_id, activity_service.now(), locale)


@activities_router.post("/{activity_id}/guest-join", response_model=GuestJoinResult)
def guest_join_activity(
    activity_id: str, body: GuestActivityJoin, request: Request, response: Response
):
    """Become a guest from an activity link and join its course, in one transaction."""
    auth_limit(request, "guest")
    with transaction() as db:
        _refuse_signed_in(db, request)
        activity = activity_service.get_activity(db, activity_id)
        token, result = activity_service.join_as_new_guest(
            db, activity, body.nickname, body.locale, activity_service.now()
        )
    set_session_cookie(response, token, guest=True)
    return result


@activities_router.post("/{activity_id}/join", response_model=ActivityJoinResult)
def join_activity(activity_id: str, body: ActivityJoin, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True, allow_guest=True)
        service.require_account_role(current, "student")
        activity = activity_service.get_activity(db, activity_id)
        return activity_service.join_by_activity(
            db, current, activity, body.display_name, activity_service.now()
        )


@activities_router.post("/{activity_id}/copy", response_model=ActivityTeacherView, status_code=201)
def copy_activity(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        at = activity_service.now()
        activity_service.require_action(db, activity, "copy", at)
        duplicate = activity_service.copy(db, activity)
        material_service.copy_to(db, activity, duplicate, at)
        teacher_bank.bank_activity(db, current.id, duplicate.draft)
        _bank_translations(db, duplicate)
        return activity_service.teacher_view(db, duplicate, at)


@activities_router.post("/{activity_id}/expansion", response_model=ActivityTeacherView)
async def write_expansion(activity_id: str, request: Request):
    """Write a stance space from the draft's narrative with the teacher's AI connection; a
    question of the built-in bank already has one and needs no AI."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        at = activity_service.now()
        activity_service.narrative_for_expansion(db, activity, at)  # refused once locked
        if activity_service.take_bank_expansion(db, activity, current.locale):
            return activity_service.teacher_view(db, activity, at)
        prepared = expansion_service.prepare(db, current, activity, at)
    written = await expansion_service.write(prepared)
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        at = activity_service.now()
        activity = activity_service.set_expansion(
            db, activity, written, at, written_from=prepared["context"]["narrative"]
        )
        return activity_service.teacher_view(db, activity, at)


@activities_router.put("/{activity_id}/expansion", response_model=ActivityTeacherView)
def update_expansion(activity_id: str, body: ActivityExpansion, request: Request):
    """The teacher's own edit of the stance space; it goes into the revision on publish."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        at = activity_service.now()
        activity = activity_service.set_expansion(db, activity, body, at)
        return activity_service.teacher_view(db, activity, at)


def _material_reader(db, current, activity_id: str):
    """(activity, students' view): the course's teacher sees every material, an enrolled
    student the visible ones of an activity that has opened. An ended activity's materials are
    deleted here if the background loop has not got to them yet: no read ever serves one."""
    activity = activity_service.get_activity(db, activity_id)
    # 試答 (先試一次): the teacher reads the copies on their own trial as its student.
    if service.is_own_trial_course(db, current, activity.course_id):
        teacher = False
    else:
        teacher = service.access_for(db, current, activity.course_id).teacher
    at = activity_service.now()
    if not teacher and not activity_service.has_opened(activity, at):
        raise DomainError("MATERIAL_NOT_FOUND", 404)
    material_service.purge_ended(db, activity, at)
    return activity, not teacher


@activities_router.get("/{activity_id}/materials", response_model=ActivityMaterialList)
def list_activity_materials(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        activity, students = _material_reader(db, current, activity_id)
        rows = material_service.of_activity(db, activity.id, visible_only=students)
        return {"items": [material_service.view(row) for row in rows]}


@activities_router.put("/{activity_id}/materials", response_model=ActivityMaterialList)
def choose_activity_materials(activity_id: str, body: ActivityMaterialSelection, request: Request):
    """The editor's whole 給學生看的資料 list. It is not part of the revision, so it may change
    after the questions lock, as long as the activity can still be edited at all."""
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        actions = activity_service.actions_for(db, activity, activity_service.now())
        if "update" not in actions and "update_details" not in actions:
            raise DomainError("ACTIVITY_ACTION_UNAVAILABLE", 409)
        material_service.choose(db, activity, [(item.id, item.visible) for item in body.items])
        rows = material_service.of_activity(db, activity.id, visible_only=False)
        return {"items": [material_service.view(row) for row in rows]}


@activities_router.get(
    "/{activity_id}/materials/{material_id}/file",
    response_model=bytes,
    response_class=Response,
    responses={200: {"content": {"application/pdf": {}}}},
)
def activity_material_file(activity_id: str, material_id: str, request: Request) -> Response:
    """An uploaded PDF for the site's viewer. Typed as bytes so the contract gate sees a
    response model; returning a Response skips it."""
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        activity, students = _material_reader(db, current, activity_id)
        stored = None
        if not activity_service.has_ended(activity, activity_service.now()):
            row = material_service.get(db, activity, material_id, visible_only=students)
            stored = material_service.file_of(db, row)
            data, content_type = stored.data, stored.content_type
    # Outside the transaction: the ended activity's purge is kept, not rolled back by the 404.
    if stored is None:
        raise DomainError("MATERIAL_NOT_FOUND", 404)
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "Cache-Control": "private, max-age=600",
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff",
        },
    )


@activities_router.get(
    "/{activity_id}/materials/{material_id}/reader", response_model=ActivityMaterialReader
)
def activity_material_reader(activity_id: str, material_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, allow_guest=True)
        activity, students = _material_reader(db, current, activity_id)
        page = None
        if not activity_service.has_ended(activity, activity_service.now()):
            row = material_service.get(db, activity, material_id, visible_only=students)
            page = material_service.reader_view(row)
    if page is None:
        raise DomainError("MATERIAL_NOT_FOUND", 404)
    return page


@activities_router.get("/{activity_id}", response_model=ActivityTeacherView)
def get_activity(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request)
        activity = _teacher_activity(db, current, activity_id)
        return {
            **activity_service.teacher_view(db, activity, activity_service.now()),
            "translated_title": activity_service.translated_title(db, activity, current.locale),
        }


@activities_router.put("/{activity_id}", response_model=ActivityTeacherView)
def update_activity(activity_id: str, body: ActivityDraft, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        at = activity_service.now()
        activity_service.require_action(db, activity, "update", at)
        activity = activity_service.update_draft(db, activity, body)
        _bank_translations(db, activity)
        return activity_service.teacher_view(db, activity, at)


@activities_router.patch("/{activity_id}", response_model=ActivityTeacherView)
def update_activity_details(activity_id: str, body: ActivityDetailsUpdate, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        at = activity_service.now()
        activity_service.require_action(db, activity, "update_details", at)
        activity = activity_service.update_details(db, activity, body, at)
        _bank_translations(db, activity)
        return activity_service.teacher_view(db, activity, at)


@activities_router.delete("/{activity_id}", status_code=204, response_class=Response)
def delete_activity(activity_id: str, request: Request):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        activity_service.require_action(db, activity, "delete", activity_service.now())
        activity_service.delete(db, activity)
    return Response(status_code=204)


@activities_router.post("/{activity_id}/{action}", response_model=ActivityTeacherView)
def transition_activity(
    activity_id: str,
    action: Literal["publish", "start_now", "end_now"],
    request: Request,
    body: ActivityTransition | None = None,
):
    with transaction() as db:
        current, _ = account(db, request, mutation=True)
        activity = _teacher_activity(db, current, activity_id, "use")
        at = activity_service.now()
        activity_service.require_action(db, activity, action, at)
        if action == "publish":
            version = body.draft_version if body else None
            activity_service.take_bank_expansion(db, activity, current.locale)
            activity_service.publish(db, activity, at, draft_version=version)
            _bank_translations(db, activity)
        elif action == "start_now":
            activity = activity_service.start_now(db, activity, at)
        else:
            activity = activity_service.end_now(db, activity, at)
            # 結束就清掉老師的資料（背景迴圈與每次讀取也會清，時間到結束的不會漏）
            material_service.purge_ended(db, activity, at)
        return activity_service.teacher_view(db, activity, at)


# ---- 個人題庫 --------------------------------------------------------------------------------


def _bank_owner(db, request: Request, mutation: bool = False) -> Account:
    current, _ = account(db, request, mutation=mutation)
    service.require_account_role(current, "teacher")
    return current


@teacher_bank_router.get("/items", response_model=TeacherBankItemList)
def list_bank_items(request: Request):
    with transaction() as db:
        owner = _bank_owner(db, request)
        items = teacher_bank.items(db, owner.id)
        return {"items": teacher_bank.views(db, owner.id, items, owner.locale)}


@teacher_bank_router.get("/items/{item_id}", response_model=TeacherBankItemView)
def get_bank_item(item_id: str, request: Request):
    with transaction() as db:
        owner = _bank_owner(db, request)
        item = teacher_bank.get(db, owner.id, item_id)
        return teacher_bank.view(db, owner.id, item, owner.locale)


@teacher_bank_router.post("/items", response_model=TeacherBankSaveResult)
def create_bank_item(body: TeacherBankItemInput, request: Request):
    with transaction() as db:
        owner = _bank_owner(db, request, mutation=True)
        item, created = teacher_bank.save(db, owner.id, body.title, body.scenario)
        shown = teacher_bank.view(db, owner.id, item, owner.locale)
        return {"item": shown, "created": created}


@teacher_bank_router.patch("/items/{item_id}", response_model=TeacherBankItemView)
def update_bank_item(item_id: str, body: TeacherBankItemInput, request: Request):
    with transaction() as db:
        owner = _bank_owner(db, request, mutation=True)
        item = teacher_bank.update(db, owner.id, item_id, body.title, body.scenario)
        return teacher_bank.view(db, owner.id, item, owner.locale)


@teacher_bank_router.post("/drafts/generate", response_model=ActivityDraftGenerated)
async def generate_bank_draft(
    body: Annotated[ActivityDraftMaterials, Form(media_type="multipart/form-data")],
    request: Request,
):
    """AI 出題 on 個人題庫's 建立題目: the same materials and answer as a course's, for any teacher
    account (no course). Nothing is stored; 建立 in the form saves the item."""
    return await _generate_draft(
        request, body, lambda db, current: service.require_account_role(current, "teacher")
    )


@teacher_bank_router.delete("/items/{item_id}", status_code=204)
def delete_bank_item(item_id: str, request: Request):
    with transaction() as db:
        owner = _bank_owner(db, request, mutation=True)
        teacher_bank.delete(db, owner.id, item_id)
    return Response(status_code=204)
