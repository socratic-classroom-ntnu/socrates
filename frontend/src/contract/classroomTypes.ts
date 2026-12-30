// Generated from FastAPI /api/v2. Regenerate with scripts/gen_classroom_types.py.
export interface components { schemas: {
  "AIConnectionInput": { "adapter": string; "model": string; "api_key"?: (string | null); "base_url"?: (string | null); "name"?: (string | null); "effort"?: ("low" | "medium" | "high" | null) };
  "AIConnectionModeInput": { "mode": "system" | "own" };
  "AIConnectionModelsInput": { "adapter": string; "api_key"?: (string | null); "base_url"?: (string | null) };
  "AIConnectionModelsView": { "models": Array<components["schemas"]["ModelOption"]> };
  "AIConnectionOwnView": { "adapter": string; "model": string; "base_url": (string | null); "name": string; "key_last4": (string | null); "enabled": boolean; "key_usable": boolean; "effort": "low" | "medium" | "high"; "effort_adjustable": boolean; "updated_at"?: (number | null) };
  "AIConnectionSystemView": { "available": boolean; "model": (string | null); "effort": ("low" | "medium" | "high" | null); "effort_adjustable": boolean };
  "AIConnectionTestView": { "ok": true };
  "AIConnectionUsageView": { "status": "ok" | "unsupported" | "failed" | "none"; "adapter": (string | null); "used": (number | null); "limit": (number | null); "remaining": (number | null); "limit_reset": ("daily" | "weekly" | "monthly" | null) };
  "AIConnectionView": { "mode": "system" | "own"; "system": components["schemas"]["AIConnectionSystemView"]; "own": (components["schemas"]["AIConnectionOwnView"] | null) };
  "AISettingsView": { "default_profile_id": (string | null); "fallback_profile_id": (string | null); "model_matrix": Record<string, string>; "budgets": Record<string, unknown>; "revision": number };
  "AIStudentCreatedView": { "account_id": string; "membership_id": string; "alias": string; "persona_id": string; "model": string; "provider_profile_id"?: (string | null) };
  "AccountView": { "id": string; "username": string; "email": string; "email_masked": string; "verified": boolean; "authority_state": "EMAIL_VERIFICATION" | "FULL_PRODUCT"; "verification_delivery"?: (components["schemas"]["VerificationDelivery"] | null); "csrf_token": string; "points": number; "achievements": Array<string>; "locale"?: ("zh-Hant" | "zh-Hans" | "en" | "es" | null); "kind": "guest" | "expired_guest" | "registered" | "deleted"; "account_role": "student" | "teacher"; "is_admin": boolean; "guest_expires_at"?: (number | null); "display_name": string; "avatar_updated_at"?: (number | null) };
  "ActivityDetailsUpdate": { "title"?: (string | null); "ends_at"?: (number | null) };
  "ActivityDraft": { "title": string; "scenario": string; "starts_at"?: (number | null); "ends_at": number };
  "ActivityDraftGenerated": { "title": string; "scenario": string; "sources": Array<components["schemas"]["ActivityDraftSource"]>; "suggestion"?: (string | null) };
  "ActivityDraftMaterials": { "texts"?: Array<string>; "urls"?: Array<string>; "files"?: Array<string> };
  "ActivityDraftSource": { "kind": "file" | "text" | "url" | "search"; "index": number; "name": string; "url"?: (string | null); "outlet"?: (string | null); "ok": boolean; "note"?: ("truncated" | "empty" | "unreadable" | "scanned" | "encrypted" | "too_many_images" | "blocked" | "timeout" | "too_large" | "unsupported" | "fetch_failed" | "not_used" | null); "chars"?: (number | null) };
  "ActivityExpansion": { "stances": Array<components["schemas"]["Stance"]>; "tutor_goal": string; "probe_hints": Array<string>; "reasons": Array<components["schemas"]["Reason"]> };
  "ActivityJoin": { "display_name": string };
  "ActivityJoinPreview": { "activity_id": string; "title": string; "course_id": string; "course_name": string; "teacher_name": string; "starts_at": number; "ends_at": number; "status": "scheduled" | "open" | "ended"; "already_enrolled": boolean; "default_display_name": string; "allow_guest": boolean; "progress": "not_started" | "in_progress" | "completed" };
  "ActivityJoinResult": { "course_id": string; "activity_id": string; "enrolled_now": boolean };
  "ActivityMaterialChoice": { "id": string; "visible": boolean };
  "ActivityMaterialLink": { "url": string };
  "ActivityMaterialList": { "items": Array<components["schemas"]["ActivityMaterialView"]> };
  "ActivityMaterialReader": { "id": string; "title": string; "url": (string | null); "fetched_at": (number | null); "paragraphs": Array<string> };
  "ActivityMaterialSelection": { "items": Array<components["schemas"]["ActivityMaterialChoice"]> };
  "ActivityMaterialUpload": { "file": string };
  "ActivityMaterialView": { "id": string; "kind": "pdf" | "youtube" | "link"; "display": "pdf" | "youtube" | "embed" | "reader"; "title": string; "source": string; "url": (string | null); "video_id": (string | null); "page_count": (number | null); "visible": boolean; "readable": boolean };
  "ActivityNotice": { "id": string; "title": string; "content": string; "time": number; "read": boolean; "pop_up": boolean; "type": "activity"; "course_name": string; "activity_id": string; "activity_name": string; "ended": boolean };
  "ActivityStudentCard": { "id": string; "title": string; "status": "scheduled" | "open" | "ended"; "starts_at": number; "ends_at": number; "progress": "not_started" | "in_progress" | "completed" };
  "ActivityStudentList": { "role": "student"; "items": Array<components["schemas"]["ActivityStudentCard"]> };
  "ActivityTeacherCard": { "id": string; "title": string; "translated_title"?: (string | null); "status": "draft" | "scheduled" | "open" | "ended"; "locked": boolean; "has_unpublished_changes": boolean; "starts_at": (number | null); "ends_at": (number | null); "available_actions": Array<"update" | "update_details" | "publish" | "start_now" | "end_now" | "copy" | "delete">; "enrolled"?: (number | null); "started"?: (number | null); "done"?: (number | null) };
  "ActivityTeacherList": { "role": "teacher"; "items": Array<components["schemas"]["ActivityTeacherCard"]> };
  "ActivityTeacherView": { "id": string; "course_id": string; "status": "draft" | "scheduled" | "open" | "ended"; "locked": boolean; "has_unpublished_changes": boolean; "revision": (number | null); "draft": components["schemas"]["ActivityDraft"]; "translated_title"?: (string | null); "draft_version": string; "expansion": (components["schemas"]["ActivityExpansion"] | null); "starts_at": (number | null); "ends_at": (number | null); "available_actions": Array<"update" | "update_details" | "publish" | "start_now" | "end_now" | "copy" | "delete"> };
  "ActivityTransition": { "draft_version"?: (string | null) };
  "AddAIStudents": { "action_id": string; "count": number; "model": string; "provider_profile_id"?: (string | null) };
  "AddAIStudentsReceipt": { "status": string; "action_id": string; "seq": number; "room_id": string; "created": Array<components["schemas"]["AIStudentCreatedView"]>; "roster_digest": string };
  "AdminAuthor": { "kind": "admin"; "name": string };
  "AdminCreate": { "username": string };
  "AdminView": { "account_id": string; "username": string; "display_name": string; "account_role": string; "is_you": boolean };
  "AnalysisEdgeView": { "source": string; "target": string; "type": "supports" | "challenges" | "qualifies" | "revises"; "provenance": "student_selected_relation" | "confirmation_snapshot" };
  "AnalysisGroupView": { "id": string; "label": string; "phase": string; "snapshot_id": string; "settlement": components["schemas"]["SettlementView"]; "persons": Array<components["schemas"]["AnalysisPersonView"]>; "nodes": Array<components["schemas"]["AnalysisNodeView"]>; "edges": Array<components["schemas"]["AnalysisEdgeView"]>; "tree_projection": Array<components["schemas"]["AnalysisTreeNodeView"]>; "roots": Array<string>; "stances": Array<components["schemas"]["GroupStanceView"]> };
  "AnalysisNodeView": { "id": string; "person_id": string; "nickname": string; "text": string; "at": number; "sequence": number; "stage": string; "question_index": number; "kind": "statement" | "post_ack_observation" | "confirmed_viewpoint"; "provenance": "student_original_quote" | "student_explicit_confirmation"; "visibility"?: ("personal" | "stage" | "group_shared" | null); "summary_digest"?: (string | null) };
  "AnalysisPersonView": { "id": string; "nickname": string; "confirmed": boolean; "confirmation_digest": (string | null); "timeline": Array<components["schemas"]["AnalysisNodeView"]>; "metrics": (components["schemas"]["SoloMetricsView"] | null); "marks": Array<"danger_tendency" | "malicious_off_topic">; "mark_message_ids": Array<string> };
  "AnalysisTranslate": { "force": boolean; "retry": boolean };
  "AnalysisTranslationView": { "label_translations": Record<string, components["schemas"]["LabelTranslationView"]>; "student_translations": Record<string, Record<string, components["schemas"]["TranscriptTranslationItem"]>>; "translation": components["schemas"]["TranscriptTranslationState"]; "remaining_batches": number };
  "AnalysisTreeNodeView": { "id": string; "parent": (string | null); "cross_references": Array<components["schemas"]["AnalysisEdgeView"]> };
  "AnnouncementInput": { "audience": "all" | "teacher" | "student"; "title": string; "content": string; "maintenance_date"?: (string | null); "maintenance_start"?: (string | null); "maintenance_end"?: (string | null) };
  "AnnouncementNotice": { "id": string; "title": string; "content": string; "time": number; "read": boolean; "pop_up": boolean; "type": "announcement"; "maintenance": (components["schemas"]["MaintenanceWindow"] | null) };
  "AnnouncementView": { "audience": "all" | "teacher" | "student"; "title": string; "content": string; "maintenance_date"?: (string | null); "maintenance_start"?: (string | null); "maintenance_end"?: (string | null); "id": string; "published_by": string; "published_by_username": (string | null); "published_at": number };
  "AttachScript": { "action_id": string; "script_id"?: (string | null); "document"?: (Record<string, unknown> | null) };
  "AttachedScriptView": { "id": string; "revision": number; "document": Record<string, unknown>; "classroom_id": string };
  "AvatarUpload": { "mime": "image/jpeg" | "image/png"; "data_base64": string };
  "BankImportResult": { "id": string; "revision": number; "question_id": string; "document": components["schemas"]["ScriptDocument"] };
  "BankMutation": { "action_id": string };
  "BankQuestionDetail": { "id": string; "title": string; "tags": Array<string>; "scenario_excerpt": string; "option_count": number; "author": (string | null); "mine": boolean; "published_at": number; "revision": number; "source_script_id"?: (string | null); "source_question_id"?: (string | null); "question": components["schemas"]["Question"] };
  "BankQuestionSummary": { "id": string; "title": string; "tags": Array<string>; "scenario_excerpt": string; "option_count": number; "author": (string | null); "mine": boolean; "published_at": number; "revision": number; "source_script_id"?: (string | null); "source_question_id"?: (string | null) };
  "BankSearchResult": { "items": Array<components["schemas"]["BankQuestionSummary"]>; "total": number; "offset": number; "limit": number };
  "BankUnpublishResult": { "id": string; "status": string };
  "ChangePasswordRequest": { "current_password": string; "new_password": string };
  "ChangePasswordView": { "status": "PASSWORD_CHANGED" };
  "ChartSemanticsView": { "sunburst": string; "sankey": string; "graph": string; "heatmap": string; "timeline": string };
  "CitationSourceView": { /** ID of the student message whose exact text contains quote. */ "message_id": string; /** Exact, unnormalised substring of the referenced SoloMessageView.text. */ "quote": string; /** Zero-based inclusive offset in UTF-16 code units to quote's first exact occurrence in SoloMessageView.text. */ "start": number; /** Zero-based exclusive offset in UTF-16 code units into SoloMessageView.text; text.slice(start, end) equals quote. */ "end": number };
  "ClassroomAISettingsView": { "default_profile_id"?: (string | null); "fallback_profile_id"?: (string | null); "model_matrix"?: Record<string, string>; "scenario_overrides"?: Record<string, unknown>; "budgets"?: Record<string, unknown>; "revision": number };
  "ClassroomActionReceipt": { "status": string; "action_id": string; "seq": number; "room_id"?: (string | null) };
  "ClassroomBatchView": { "id": string; "classroom_id": string; "batch_id": string; "code": (string | null) };
  "ClassroomEventPage": { "events": Array<components["schemas"]["ClassroomEventView"]>; "latest_seq": number; "more": boolean };
  "ClassroomEventView": { "seq": number; "type": string; "payload": Record<string, unknown> };
  "ClearAIStudents": { "action_id": string };
  "ClearAIStudentsReceipt": { "status": string; "action_id": string; "seq": number; "room_id": string; "removed": number; "roster_digest": string };
  "Command": { "action_id": string; "kind": "start" | "draft" | "answer" | "barrage" | "focus_message" | "next" | "end" | "approve_question" | "regenerate_question" | "personal_summary"; "data"?: Record<string, unknown> };
  "Configure": { "action_id": string; "expected_roster_digest": string; "group_count": number; "members_per_group": number; "assignments"?: Record<string, number>; "avatar_pack_id": string };
  "ConfirmViewpointBody": { "summary_digest": string };
  "ConnectionTestView": { "status": "READY"; "provider_profile_id": string; "adapter": "openrouter" | "openai" | "anthropic" | "gemini" | "openai-compatible"; "model_count": number; "sample": Array<components["schemas"]["DiscoveredModel"]>; "observed_at": number };
  "CourseCreate": { "name": string; "teacher_name": string; "intro": string; "goals": string };
  "CourseJoin": { "code": string; "display_name": string };
  "CourseLearningCard": { "id": string; "name": string; "teacher_name": string; "open_activity_count": number; "highlight": (components["schemas"]["ActivityStudentCard"] | null) };
  "CourseLists": { "teaching": Array<components["schemas"]["CourseTeachingCard"]>; "learning": Array<components["schemas"]["CourseLearningCard"]> };
  "CourseStudentView": { "role": "student"; "id": string; "name": string; "teacher_name": string; "intro": string; "code": (string | null); "display_name": string; "original_name"?: (string | null); "original_intro"?: (string | null); "intro_origin"?: ("ai" | "teacher" | "bank" | null); "intro_lang"?: (string | null); "original_intro_lang"?: (string | null) };
  "CourseTeacherView": { "role": "teacher"; "id": string; "name": string; "translated_name"?: (string | null); "teacher_name": string; "intro": string; "goals": string; "code": string; "code_enabled": boolean; "allow_guest": boolean; "student_count": number; "activity_count": number; "available_actions": Array<"update" | "rotate_code" | "disable_code" | "enable_code" | "create_activity" | "delete"> };
  "CourseTeachingCard": { "id": string; "name": string; "translated_name"?: (string | null); "teacher_name": string; "code": string; "code_enabled": boolean; "student_count": number; "activity_count": number; "open_activity_count": number; "last_activity_created_at": (number | null) };
  "CourseUpdate": { "name"?: (string | null); "teacher_name"?: (string | null); "intro"?: (string | null); "goals"?: (string | null); "allow_guest"?: (boolean | null) };
  "CreateBatch": { "action_id": string; "script_id": string };
  "CreateClassroom": { "action_id": string; "title": string };
  "CreateProfile": { "name": string; "adapter": string; "base_url"?: (string | null); "organization"?: (string | null); "project"?: (string | null); "default_model": string; "credential_mode": "PERSISTENT" | "SESSION"; "credential"?: (string | null) };
  "CreateRoom": { "script_id": string };
  "CredentialUpdate": { "credential": string; "credential_mode": "PERSISTENT" | "SESSION" };
  "DecisionFactorCountView": { "factor_id": string; "factor_label": (string | null); "student_count": number };
  "DecisionFactorView": { "factor_id": string; "factor_label": (string | null); "sources": Array<components["schemas"]["DecisionSourceView"]> };
  "DecisionFactorsView": { "activity_id": string; "revision_id": (string | null); "taxonomy_source": "catalog" | "activity"; "taxonomy_version": string; "factors": Array<components["schemas"]["FactorOptionView"]>; "stance_space": Array<components["schemas"]["FactorStanceOptionView"]>; "stances": Array<components["schemas"]["FactorStanceView"]>; "students": Array<components["schemas"]["FactorStudentView"]>; "label_translations"?: Record<string, components["schemas"]["LabelTranslationView"]>; "student_translations"?: Record<string, Record<string, components["schemas"]["TranscriptTranslationItem"]>>; "translation"?: (components["schemas"]["TranscriptTranslationState"] | null) };
  "DecisionSourceView": { /** ID of the student message whose exact text contains quote. */ "message_id": string; /** Exact, unnormalised substring of the referenced SoloMessageView.text. */ "quote": string; /** Zero-based inclusive offset in UTF-16 code units to quote's first exact occurrence in SoloMessageView.text. */ "start": number; /** Zero-based exclusive offset in UTF-16 code units into SoloMessageView.text; text.slice(start, end) equals quote. */ "end": number; "method": "tutor" | "rule" };
  "DeleteAccountCoursesView": { "can_delete": boolean; "courses": Array<string> };
  "DeleteAccountRequest": { "username": string };
  "DeleteAccountView": { "status": "ACCOUNT_DELETED" };
  "DemoAccountView": { "username": string; "role": "teacher" | "student" };
  "DemoLoginView": { "password": string; "accounts": Array<components["schemas"]["DemoAccountView"]> };
  "DeployAuthor": { "kind": "deploy" };
  "DiscoveredModel": { "id": string; "name": (string | null); "pricing"?: unknown; "supported_parameters": Array<string>; "structured_outputs": (boolean | null); "reasoning": (Record<string, unknown> | null) };
  "EvalCaseView": { "id": string; "category": string; "messages": Array<string>; "locale": string; "runs": number; "schema": (number | null); "move": (number | null); "flags": (number | null); "check": (number | null); "language": (number | null); "leaked": number; "notes": Array<string> };
  "EvalMeasureView": { "key": "schema" | "flags" | "move" | "check" | "language" | "citations"; "rate": (number | null); "count": number };
  "EvalReportView": { "scenario": string; "tutor_goal": string; "days": number; "runs": number; "leaked": number; "totals": Array<components["schemas"]["EvalMeasureView"]>; "cases": Array<components["schemas"]["EvalCaseView"]> };
  "FactorOptionView": { "factor_id": string; "factor_label": (string | null) };
  "FactorScenarioView": { "scenario_index": number; "current_position": string; "stance_id": (string | null); "stance_label": (string | null); "evidence_status": "classified" | "no_verified_quote" | "unclassified"; "factors": Array<components["schemas"]["DecisionFactorView"]> };
  "FactorStanceOptionView": { "stance_id": string; "stance_label": string };
  "FactorStanceView": { "stance_id": (string | null); "stance_label": (string | null); "student_count": number; "classified_count": number; "factors": Array<components["schemas"]["DecisionFactorCountView"]> };
  "FactorStudentView": { "enrollment_id": string; "display_name": string; "scenarios": Array<components["schemas"]["FactorScenarioView"]> };
  "FeaturesView": { "group_mode": boolean; "voice_mode": boolean };
  "FeedbackCreate": { "kind"?: ("problem" | "suggestion" | "other" | null); "message": string; "contact"?: (string | null); "page": string; "viewport": components["schemas"]["Viewport"]; "locale": string; "screenshot"?: (components["schemas"]["ScreenshotUpload"] | null) };
  "FeedbackCreated": { "id": string };
  "FeedbackItem": { "id": string; "created_at": number; "kind": ("problem" | "suggestion" | "other" | null); "message": string; "contact": (string | null); "page": string; "viewport_w": number; "viewport_h": number; "locale": string; "user_agent": string; "release_id": string; "identity": "teacher" | "student" | "guest" | "anonymous"; "account_kind": ("registered" | "guest" | "expired_guest" | "deleted" | null); "account_name": (string | null); "has_screenshot": boolean };
  "FeedbackPage": { "items": Array<components["schemas"]["FeedbackItem"]>; "page": number; "has_more": boolean };
  "FeedbackScreenshot": { "mime": "image/png" | "image/jpeg" | "image/webp"; "data_base64": string };
  "FinalSummaryPointView": { "text": string; "sources": Array<components["schemas"]["CitationSourceView"]> };
  "FinalSummaryView": { "points": Array<components["schemas"]["FinalSummaryPointView"]>; "trajectory": Array<components["schemas"]["FinalTrajectoryStepView"]>; "final_position": string; "reasoning_style": string; "open_question": string };
  "FinalTrajectoryStepView": { "position": string; "shift_reason": string; "sources": Array<components["schemas"]["CitationSourceView"]> };
  "GroupActionReceipt": { "status": string; "action_id": string; "seq": number; "room_id"?: (string | null) };
  "GroupAnalysisView": { "schema": "socrates/group-analysis/v1"; "classroom_id": string; "title": string; "groups": Array<components["schemas"]["AnalysisGroupView"]>; "basis": "attributed_original_quotes"; "identity": "nickname_and_classroom_scoped_pseudonym"; "chart_semantics": components["schemas"]["ChartSemanticsView"] };
  "GroupCollectionView": { "kind": "GroupCollection"; "id": string; "role": "teacher" | "student"; "route"?: (Record<string, string> | null); "title"?: (string | null); "phase"?: (string | null); "code"?: (string | null); "asset_classroom_id"?: (string | null); "ai_settings"?: (components["schemas"]["ClassroomAISettingsView"] | null); "features"?: (Record<string, unknown> | null); "roster"?: Array<Record<string, unknown>>; "roster_digest"?: (string | null); "configuration"?: (Record<string, unknown> | null); "groups"?: Array<Record<string, unknown>>; "available_actions"?: Array<string>; "unavailable_actions"?: Record<string, string> };
  "GroupCommand": { "action_id": string; "kind": string; "data"?: Record<string, unknown> };
  "GroupMemberIdentityView": { "username": string; "scope": "teacher_hover_only" };
  "GroupMetaView": { "id": string; "number": number; "label": string };
  "GroupRunView": { "kind": "GroupRun"; "id": string; "role": "teacher" | "student"; "seq": number; "title": string; "phase": string; "deadline_at": (number | null); "member_id": (string | null); "members": Array<Record<string, unknown>>; "runtime_mode": string; "session_batch_id": string; "group_label": string; "classroom_id": string; "question": (components["schemas"]["PublicQuestion"] | null); "transcript": Array<Record<string, unknown>>; "arguments": Array<Record<string, unknown>>; "edges": Array<Record<string, unknown>>; "settlement": Record<string, unknown>; "confirmed_members": Array<string>; "my_summary": (Record<string, unknown> | null); "avatar_pack_id": string; "source_mode": string; "focus_notice"?: unknown; "personal"?: (Record<string, unknown> | null); "available_actions"?: Array<string>; "unavailable_actions"?: Record<string, string>; "personal_progress"?: (Record<string, unknown> | null); "personal_overview"?: (Array<Record<string, unknown>> | null) };
  "GroupStanceView": { "question_index": number; "question_id": string; "question_title": string; "run_id": string; "run_phase": string; "basis": "personal_baseline"; "members": number; "confirmed": number; "unconfirmed": number; "unconfirmed_by_status": Record<string, number>; "options": Array<components["schemas"]["StanceOptionView"]>; "differing": boolean };
  "GroupStartReceipt": { "status": string; "action_id": string; "seq": number; "room_id"?: (string | null); "groups": Array<components["schemas"]["GroupMetaView"]>; "snapshot_id": string };
  "GuestActivityJoin": { "nickname": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" };
  "GuestCourseJoin": { "code": string; "nickname": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" };
  "GuestExpiryNotice": { "id": string; "title": string; "content": string; "time": number; "read": boolean; "pop_up": boolean; "type": "guest_expiry"; "guest_expires_at": number };
  "GuestJoin": { "nickname": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" };
  "GuestJoinResult": { "account": components["schemas"]["AccountView"]; "course_id": string; "activity_id": (string | null); "activity_status": ("scheduled" | "open" | "ended" | null) };
  "GuestUpgrade": { "username": string; "email": string; "password": string; "next"?: (string | null) };
  "HTTPValidationError": { "detail"?: Array<components["schemas"]["ValidationError"]> };
  "ImportQuestion": { "action_id": string; "script_id": string };
  "InteractionCountView": { "kind": "request" | "model"; "name": string; "count": number; "last_at": number };
  "InteractionExportView": { "days": number; "records": Array<components["schemas"]["InteractionRecordView"]> };
  "InteractionLogView": { "days": number; "enabled": boolean; "total": number; "subjects": number; "counts": Array<components["schemas"]["InteractionCountView"]> };
  "InteractionRecordView": { "at": number; "kind": "request" | "model"; "name": string; "subject": (string | null); "outcome": string; "latency_ms": (number | null); "data": Record<string, unknown> };
  "JoinPreview": { "course_id": string; "name": string; "teacher_name": string; "already_enrolled": boolean; "default_display_name": string; "open_activity_title": (string | null); "allow_guest": boolean };
  "JoinRoom": { "code": string; "alias": string; "avatar": string };
  "LabelTranslationView": { "status": "pending" | "ready" | "failed"; "text": string; "origin": "bank" | "ai" };
  "LegacyGroupView": { "kind": "Legacy"; "id": string };
  "LibraryClassroomDetailView": { "id": string; "title": string; "revision": number; "assets": Record<string, unknown>; "scripts": Array<Record<string, unknown>>; "sessions": Array<Record<string, unknown>>; "lessons": Array<Record<string, unknown>> };
  "LibraryClassroomView": { "id": string; "title": string; "revision": number };
  "LocaleUpdate": { "locale": "zh-Hant" | "zh-Hans" | "en" | "es" };
  "Login": { "login": string; "password": string };
  "LoginView": { "id": string; "username": string; "email": string; "email_masked": string; "verified": boolean; "authority_state": "EMAIL_VERIFICATION" | "FULL_PRODUCT"; "verification_delivery"?: (components["schemas"]["VerificationDelivery"] | null); "csrf_token": string; "points": number; "achievements": Array<string>; "locale"?: ("zh-Hant" | "zh-Hans" | "en" | "es" | null); "kind": "guest" | "expired_guest" | "registered" | "deleted"; "account_role": "student" | "teacher"; "is_admin": boolean; "guest_expires_at"?: (number | null); "display_name": string; "avatar_updated_at"?: (number | null); "guest_merge": "MERGED" | "NONE" | "REFUSED_TEACHER" };
  "MailRequest": { "email": string };
  "MailRequestView": { "status": "REQUEST_RECORDED"; "message": string };
  "MaintenanceWindow": { "date": string; "start": string; "end": string };
  "MemberView": { "id": string; "alias": string; "avatar": string; "seat": number; "online": boolean; "points": number; "achievements": Array<string>; "username"?: (string | null); "actor_type": "human" | "llm_student"; "persona_id"?: (string | null) };
  "ModelDiscoveryView": { "provider_profile_id": string; "adapter": "openrouter" | "openai" | "anthropic" | "gemini" | "openai-compatible"; "models": Array<components["schemas"]["DiscoveredModel"]>; "manual_model_id_allowed": boolean; "observed_at": number };
  "ModelOption": { "id": string; "name": string; "provider": (string | null); "free": boolean; "effort_adjustable": boolean };
  "NotificationReadInput": { "id": string };
  "Option": { "id": string; "text": string };
  "OtherSuggestionRequest": { "question_id": string; "title": string; "scenario": string; "existing_options"?: Array<string>; "room_id"?: (string | null) };
  "OtherSuggestionView": { "suggestion_text": string; "suggestion_id": string; "suggestion_model"?: (string | null); "suggestion_provider": string; "provider_profile_id"?: (string | null); "classroom_owner_id"?: (string | null) };
  "PasswordResetView": { "status": "PASSWORD_RESET" };
  "PersonalSummaryView": { "current_position": string; "reason_summary": string; "relevant_conditions": Array<string>; "unresolved_issue": string; "principle_note": string; "sources"?: Array<components["schemas"]["CitationSourceView"]> };
  "PracticeDialogue": { "activity_id": string; "attempt_id": string; "topic_id": string; "title": string; "body": string; "category": ("life" | "honesty" | "self" | "tech" | null); "status": "in_progress" | "completed"; "created_at": number; "updated_at": number; "available_actions": Array<"delete">; "conclusion"?: (string | null); "conclusion_unconfirmed": boolean };
  "PracticeList": { "dialogues": Array<components["schemas"]["PracticeDialogue"]>; "quota": components["schemas"]["PracticeQuota"] };
  "PracticeQuota": { "limit": number; "used_today": number; "remaining": number };
  "PracticeStart": { "bank_item_id": string };
  "PracticeStarted": { "activity_id": string; "attempt_id": string; "resumed": boolean };
  "PracticeTopic": { "id": string; "title": string; "body": string; "category": "life" | "honesty" | "self" | "tech"; "recommended": boolean };
  "ProfileDeletedView": { "status": "DELETED"; "profile_id": string };
  "ProfileUpdate": { "display_name": string };
  "ProfileView": { "id": string; "name": string; "adapter": "openrouter" | "openai" | "anthropic" | "gemini" | "openai-compatible"; "base_url": (string | null); "organization": (string | null); "project": (string | null); "default_model": string; "credential_mode": "PERSISTENT" | "SESSION"; "has_credential": boolean; "secret_last4": (string | null); "enabled": boolean; "metadata": Record<string, unknown>; "updated_at": number };
  "PublicActivityPreview": { "course_name": string; "allow_guest": boolean; "status": "scheduled" | "open" | "ended" };
  "PublicConfigView": { "google_cse_id": string; "search_scope": string; "search_state": string; "debug_mode": boolean; "demo_login"?: (components["schemas"]["DemoLoginView"] | null); "features": components["schemas"]["FeaturesView"] };
  "PublicJoinPreview": { "course_name": string; "allow_guest": boolean };
  "PublicQuestion": { "id": string; "title": string; "scenario": string; "options": Array<components["schemas"]["Option"]>; "duration_seconds": number; "argument_required": boolean; "tutor_goal": string; "probe_hints"?: Array<string>; "max_focus_turns": number; "focus_response_seconds": number; "sender_point_cap": number; "receiver_point_cap": number; "max_personal_turns": number; "personal_seconds": number };
  "Publish": { "action_id": string; "script_id": string; "question_id": string; "title"?: (string | null); "tags"?: Array<string> };
  "Question": { "id": string; "title": string; "scenario": string; "options": Array<components["schemas"]["Option"]>; "duration_seconds": number; "argument_required": boolean; "tutor_goal": string; "probe_hints"?: Array<string>; "max_focus_turns": number; "focus_response_seconds": number; "sender_point_cap": number; "receiver_point_cap": number; "max_personal_turns": number; "personal_seconds": number; "scenario_ai"?: (components["schemas"]["ScenarioAI"] | null) };
  "RadarDimensionUpdate": { "name": string };
  "RadarDimensionView": { "index": number; "name": string; "low_pole": string; "high_pole": string; "source": "embedding" | "llm" };
  "RadarScoreView": { "dimension_index": number; "score": number; "sources": Array<components["schemas"]["CitationSourceView"]> };
  "RadarStudentView": { "student_id": string; "display_name": string; "scores": Array<components["schemas"]["RadarScoreView"]> };
  "RadarView": { "dimensions": Array<components["schemas"]["RadarDimensionView"]>; "students": Array<components["schemas"]["RadarStudentView"]> };
  "Reaction": { "action_id": string; "kind": "heart" | "like" | "gift"; "focus_id": string; "turn_index": number };
  "ReadinessView": { "status": "ready"; "database": "connected"; "runtime": "classroom" };
  "Reason": { "id": string; "label": string; "description": string };
  "Register": { "username": string; "email": string; "password": string; "account_role"?: ("student" | "teacher" | null); "next"?: (string | null) };
  "ResendWebhookView": { "status": "RECORDED"; "matched": boolean; "provider_status"?: (string | null) };
  "ResetRequest": { "token": string; "password": string };
  "RevisionView": { "schema": "socrates/revision/v1"; "source_sha": string; "worktree_sha256": string; "environment": string; "feature_revision": number; "provider_profiles": boolean; "classroom_owner_routing": boolean; "observed_at": number };
  "RoomBudgetView": { "live_llm_call_budget": number; "used": number };
  "RoomSummary": { "id": string; "title": string; "phase": string; "teacher": boolean };
  "RoomView": { "id": string; "code": (string | null); "title": string; "role": "teacher" | "student"; "member_id": (string | null); "phase": string; "seq": number; "server_now": number; "deadline_at": (number | null); "question": (components["schemas"]["PublicQuestion"] | null); "question_index": number; "question_run_id": (string | null); "question_count": number; "members": Array<components["schemas"]["MemberView"]>; "my_draft": (Record<string, unknown> | null); "my_answer": (Record<string, unknown> | null); "distribution": Array<Record<string, unknown>>; "focus": (Record<string, unknown> | null); "transcript": Array<Record<string, unknown>>; "preview": (components["schemas"]["PublicQuestion"] | null); "summaries": Record<string, unknown>; "available_actions": Array<string>; "source_mode": string; "last_error": (string | null) };
  "SampleQuestionDraft": { "id": string; "title": string; "scenario": string; "options"?: Array<components["schemas"]["Option"]>; "duration_seconds": number; "argument_required": boolean; "tutor_goal": string; "probe_hints"?: Array<string>; "max_focus_turns": number; "focus_response_seconds": number; "sender_point_cap": number; "receiver_point_cap": number; "max_personal_turns": number; "personal_seconds": number };
  "SampleQuestionSet": { "title": string; "questions": Array<components["schemas"]["SampleQuestionDraft"]> };
  "ScenarioAI": { "provider_profile_id": string; "model": string };
  "ScenarioTranslationView": { "translating": boolean };
  "ScreenshotUpload": { "mime": string; "data_base64": string };
  "ScriptAssistRequest": { "request": string; "document"?: Record<string, unknown>; "question_index"?: (number | null); "script_id"?: (string | null) };
  "ScriptAssistView": { "question": components["schemas"]["PublicQuestion"]; "question_index": (number | null); "rationale": string; "model": (string | null); "provider": (string | null) };
  "ScriptDocument": { "title": string; "mode": "static" | "dynamic"; "questions": Array<components["schemas"]["Question"]>; "max_questions": number; "preview_seconds": number; "live_llm_call_budget": number };
  "ScriptRevisionView": { "id": string; "revision": number };
  "ScriptSave": { "document": components["schemas"]["ScriptDocument"]; "expected_revision"?: (number | null) };
  "ScriptView": { "id": string; "revision": number; "document": Record<string, unknown> };
  "SendMessageBody": { "text": string; "revise_hint"?: ("stance" | "reason" | "condition" | "changed_mind" | null); "send_id"?: (string | null); "scenario_text"?: (string | null) };
  "SettingsUpdate": { "default_profile_id"?: (string | null); "fallback_profile_id"?: (string | null); "model_matrix"?: Record<string, string>; "budgets"?: Record<string, unknown>; "active_room_id"?: (string | null) };
  "SettlementView": { "state": "EXPLORING" | "CURRENT_PHASE_FINISHING" | "FINAL_STAGE" | "SETTLED"; "latched_at"?: (number | null); "latched_phase"?: (string | null); "final_stage_count"?: (number | null); "started_at"?: (number | null); "settled_at"?: (number | null); "ended_by"?: ("system" | "teacher" | null); "end_reason"?: ("final_stage_complete" | "teacher_force_end" | null); "incomplete_members"?: (Array<string> | null); "member_status"?: (Record<string, "confirmed" | "incomplete"> | null) };
  "SignedOutView": { "status": "SIGNED_OUT" };
  "SoloActivityAnalysisView": { "activity_id": string; "title": string; "course_id": string; "course_name": string; "status": "draft" | "scheduled" | "open" | "ended"; "ends_at": (number | null); "generated_at": number; "revision_id": (string | null); "summary": components["schemas"]["SoloAnalysisSummaryView"]; "students": Array<components["schemas"]["SoloAnalysisStudentView"]> };
  "SoloActivityProgressView": { "activity_id": string; "title": string; "course_id": string; "course_name": string; "original_title"?: (string | null); "original_course_name"?: (string | null); "status": "draft" | "scheduled" | "open" | "ended"; "ends_at": (number | null); "generated_at": number; "summary": components["schemas"]["SoloProgressSummaryView"]; "students": Array<components["schemas"]["SoloStudentProgressView"]> };
  "SoloActivityView": { "activity_id": string; "title": string; "course_id": string; "course_name": string; "status": "scheduled" | "open" | "ended"; "starts_at": (number | null); "ends_at": number; "attempt": (components["schemas"]["SoloAttemptBrief"] | null); "practice": boolean };
  "SoloAnalysisStudentView": { "enrollment_id": string; "display_name": string; "kind": "registered" | "guest" | "expired_guest" | "deleted"; "guest_number": (number | null); "confirmed_scenarios": number; "current_position": string; "reason_summary": string; "relevant_conditions": Array<string>; "final_status": ("confirmed" | "unconfirmed" | null); "marks": Array<"danger_tendency" | "malicious_off_topic">; "mark_message_ids": Array<string>; "final_summary": (components["schemas"]["FinalSummaryView"] | null) };
  "SoloAnalysisSummaryView": { "enrolled": number; "started": number; "done": number; "in_progress": number };
  "SoloAnswerEvidenceView": { "message_id": string; "scenario_index": number; "prompt_id": (string | null); "prompt_move": (string | null); "judged": boolean; "behaviors": Array<"off_topic" | "built_on_tutor" | "gave_reason" | "asked_question" | "used_example" | "considered_counterpoint" | "self_corrected">; "stage": (0 | 1 | 2 | 3 | null); "position_shifted": boolean };
  "SoloAttemptBrief": { "id": string; "state": "answering" | "awaiting_tutor" | "tutor_unavailable" | "in_dialogue" | "confirming" | "between_scenarios" | "reviewing" | "awaiting_reflection_prompt" | "reflecting" | "budget_exhausted" | "completed" | "talking_after_summary" | "awaiting_after_summary" | "after_summary_unavailable"; "scenario_index": number; "progress": Array<components["schemas"]["SoloScenarioProgressView"]>; "review_status": "not_started" | "in_progress" | "completed"; "current_turn": number };
  "SoloAttemptExportView": { "filename": string; "markdown": string };
  "SoloAttemptView": { "id": string; "activity_id": string; "activity_title": string; "course_id": string; "course_name": string; "display_name": string; "state": "answering" | "awaiting_tutor" | "tutor_unavailable" | "in_dialogue" | "confirming" | "between_scenarios" | "reviewing" | "awaiting_reflection_prompt" | "reflecting" | "budget_exhausted" | "completed" | "talking_after_summary" | "awaiting_after_summary" | "after_summary_unavailable"; "scenario_index": number; "scenarios": Array<components["schemas"]["SoloScenarioView"]>; "messages": Array<components["schemas"]["SoloMessageView"]>; "candidate_summary": (components["schemas"]["PersonalSummaryView"] | null); "summary_digest": (string | null); "principle_hint": ("後果主義" | "義務論" | "混合" | null); "revising": boolean; "rejected_summary": (components["schemas"]["PersonalSummaryView"] | null); "notice": ("tutor_unavailable" | "owner_provider_missing" | null); "final_summary": (components["schemas"]["FinalSummaryView"] | null); "final_digest": (string | null); "final_status": ("confirmed" | "unconfirmed" | null); "final_revised": boolean; "next_scenario_failed": boolean; "writing_next_scenario": boolean; "after_summary_capped": boolean; "available_actions": Array<"send_message" | "retry" | "confirm_viewpoint" | "revise_viewpoint" | "next_scenario" | "submit_review" | "retry_reflection_prompt" | "continue_reflection" | "submit_reflection" | "continue_without_tutor" | "talk_more" | "refresh_summary" | "talk_after_summary">; "voice_available": boolean };
  "SoloCourseRosterView": { "course_id": string; "course_name": string; "generated_at": number; "counted_activities": number; "summary": components["schemas"]["SoloRosterSummaryView"]; "students": Array<components["schemas"]["SoloRosterStudentView"]> };
  "SoloDiscussionView": { "scenario_index": number; "coverage": components["schemas"]["SoloMetricView"]; "limited_responses": components["schemas"]["SoloMetricView"]; "needs_support": (boolean | null); "comparison": (components["schemas"]["SoloReasonComparisonView"] | null) };
  "SoloMessageView": { "id": string; "scenario_index": number; "role": "student" | "tutor"; "text": string; "created_at": number; "move": ("probe" | "clarify" | "challenge" | "reflect" | "summarize" | "hypothetical" | null); "revise_hint": ("stance" | "reason" | "condition" | "changed_mind" | null); "final_feedback": boolean; "after_summary": boolean; "locale": (string | null) };
  "SoloMetricView": { "value": (number | null); "numerator": number; "denominator": number; "unavailable_reason": ("no_data" | "no_opportunity" | "missing_context" | null); "message_ids": Array<string> };
  "SoloMetricsView": { "engagement": components["schemas"]["SoloMetricView"]; "distraction": components["schemas"]["SoloMetricView"]; "depth": components["schemas"]["SoloMetricView"]; "initiative": components["schemas"]["SoloMetricView"]; "reflection": components["schemas"]["SoloMetricView"]; "position_shifts": number; "judged_messages": number; "coverage"?: (components["schemas"]["SoloMetricView"] | null); "recent_distraction"?: (components["schemas"]["SoloMetricView"] | null); "elaboration"?: (components["schemas"]["SoloMetricView"] | null); "low_effort"?: (components["schemas"]["SoloMetricView"] | null); "discussion"?: (components["schemas"]["SoloDiscussionView"] | null); "current_off_topic_streak"?: (number | null); "longest_off_topic_streak"?: (number | null); "recovery"?: (components["schemas"]["SoloMetricView"] | null); "evidence"?: Array<components["schemas"]["SoloAnswerEvidenceView"]> };
  "SoloProgressCellView": { "status": "answering" | "in_dialogue" | "confirming" | "confirmed" | "capped"; "turns": (number | null) };
  "SoloProgressSummaryView": { "enrolled": number; "started": number; "done": number; "attention": number };
  "SoloReasonComparisonView": { "kind": "position_shift" | "adjacent_reasons"; "message_ids": Array<string>; "shift_message_id": (string | null); "context_message_ids": Array<string> };
  "SoloRosterStudentView": { "enrollment_id": string; "display_name": string; "kind": "registered" | "guest" | "expired_guest" | "deleted"; "guest_number": (number | null); "email": (string | null); "joined_at": number; "last_activity_at": (number | null); "completed_activities": number };
  "SoloRosterSummaryView": { "total": number; "registered": number; "guests": number; "expired_guests": number; "deleted": number };
  "SoloScenarioChangeView": { "condition": string; "before": string; "after": string };
  "SoloScenarioProgressView": { "index": number; "status": "in_dialogue" | "confirmed" | "capped" };
  "SoloScenarioView": { "index": number; "id": string; "text": string; "change": (components["schemas"]["SoloScenarioChangeView"] | null); "answer": (string | null); "status": "in_progress" | "goal_met" | "capped"; "confirmed_summary": (components["schemas"]["PersonalSummaryView"] | null); "capped_summary"?: (components["schemas"]["PersonalSummaryView"] | null); "lead"?: (string | null); "original_text"?: (string | null); "translation_origin"?: ("ai" | "teacher" | "bank" | "untranslated" | null); "text_lang"?: (string | null); "original_lang"?: (string | null) };
  "SoloSearchBody": { "kind": "free" | "news" | "experts" | "opposing" | "terms"; "query": string; "after"?: (string | null) };
  "SoloSearchDigestView": { "lead": string; "points": Array<components["schemas"]["SoloSearchPointView"]>; "think": string };
  "SoloSearchExpertView": { "name": string; "identity": string; "view": string; "url": string; "outlet": string; "title": string };
  "SoloSearchList": { "limit": number; "used": number; "available": boolean; "ended": boolean; "items": Array<components["schemas"]["SoloSearchView"]> };
  "SoloSearchMaterialView": { "material_id": string; "title": string; "excerpt": string };
  "SoloSearchPageView": { "url": string; "title": string; "outlet": string; "display": "embed" | "youtube" | "reader" | "none"; "frame_url": (string | null); "video_id": (string | null); "paragraphs": Array<string> };
  "SoloSearchPointView": { "label": string; "text": string };
  "SoloSearchSourceView": { "url": string; "title": string; "outlet": string; "excerpt": string; "translated_from": (string | null) };
  "SoloSearchTermView": { "term": string; "meaning": string; "url": string };
  "SoloSearchView": { "id": string; "kind": "free" | "news" | "experts" | "opposing" | "terms"; "query": string; "search_terms": string; "outcome": "results" | "empty" | "declined" | "off_topic"; "counted": boolean; "summary": string; "digest": (components["schemas"]["SoloSearchDigestView"] | null); "sources": Array<components["schemas"]["SoloSearchSourceView"]>; "material": (components["schemas"]["SoloSearchMaterialView"] | null); "suggestions": Array<string>; "experts": Array<components["schemas"]["SoloSearchExpertView"]>; "glossary": Array<components["schemas"]["SoloSearchTermView"]>; "created_at": number };
  "SoloStudentProgressView": { "enrollment_id": string; "display_name": string; "kind": "registered" | "guest" | "expired_guest" | "deleted"; "guest_number": (number | null); "overall": "not_started" | "in_progress" | "done"; "cells": Array<components["schemas"]["SoloProgressCellView"]>; "review_status": "not_started" | "in_progress" | "completed"; "final_status": ("confirmed" | "unconfirmed" | null); "last_activity_at": (number | null); "attention": boolean; "metrics": (components["schemas"]["SoloMetricsView"] | null); "marks": Array<"danger_tendency" | "malicious_off_topic">; "mark_message_ids": Array<string> };
  "Stance": { "id": string; "label": string; "description": string };
  "StanceOptionView": { "option_id": string; "text": string; "count": number; "percent": number };
  "Start": { "action_id": string; "expected_roster_digest": string; "accept_temporary_aliases": boolean };
  "SystemAIInput": { "adapter": string; "model": string; "api_key"?: (string | null); "base_url"?: (string | null); "effort"?: ("low" | "medium" | "high" | null) };
  "SystemAIModelsInput": { "adapter": string; "api_key"?: (string | null); "base_url"?: (string | null) };
  "SystemAIModelsView": { "models": Array<components["schemas"]["ModelOption"]> };
  "SystemAITestView": { "ok": true };
  "SystemAIView": { "configured": boolean; "adapter": (string | null); "model": (string | null); "base_url": (string | null); "key_last4": (string | null); "effort": ("low" | "medium" | "high" | null); "effort_adjustable": boolean; "updated_at": (number | null); "updated_by": ((components["schemas"]["AdminAuthor"] | components["schemas"]["DeployAuthor"]) | null); "fallback_enabled": boolean };
  "TeacherActivityView": { "id": string; "title": string; "course_id": string; "course_name": string; "original_title"?: (string | null); "original_course_name"?: (string | null); "status": "draft" | "scheduled" | "open" | "ended" };
  "TeacherAttemptView": { "id": string; "state": "answering" | "awaiting_tutor" | "tutor_unavailable" | "in_dialogue" | "confirming" | "between_scenarios" | "reviewing" | "awaiting_reflection_prompt" | "reflecting" | "budget_exhausted" | "completed" | "talking_after_summary" | "awaiting_after_summary" | "after_summary_unavailable"; "scenario_index": number; "scenarios": Array<components["schemas"]["TeacherScenarioView"]>; "messages": Array<components["schemas"]["SoloMessageView"]>; "candidate_summary": (components["schemas"]["PersonalSummaryView"] | null); "revising": boolean; "final_summary": (components["schemas"]["FinalSummaryView"] | null); "final_status": ("confirmed" | "unconfirmed" | null); "final_revised": boolean; "review_status": "not_started" | "in_progress" | "completed"; "cells": Array<components["schemas"]["SoloProgressCellView"]> };
  "TeacherBankItemInput": { "title": string; "scenario": string };
  "TeacherBankItemList": { "items": Array<components["schemas"]["TeacherBankItemView"]> };
  "TeacherBankItemView": { "id": string; "title": string; "scenario": string; "translated_title"?: (string | null); "translated_scenario"?: (string | null); "translation_origin"?: ("ai" | "teacher" | "bank" | null); "text_lang"?: (string | null); "original_lang"?: (string | null) };
  "TeacherBankSaveResult": { "item": components["schemas"]["TeacherBankItemView"]; "created": boolean };
  "TeacherMarkedMessageView": { "message_id": string; "marks": Array<"danger_tendency" | "malicious_off_topic"> };
  "TeacherScenarioView": { "index": number; "id": string; "text": string; "change": (components["schemas"]["SoloScenarioChangeView"] | null); "answer": (string | null); "status": "in_progress" | "goal_met" | "capped"; "confirmed_summary": (components["schemas"]["PersonalSummaryView"] | null); "rejected_at": Array<number>; "first_message_id": (string | null); "lead"?: (string | null); "original_text"?: (string | null); "translation_origin"?: ("ai" | "teacher" | "bank" | "untranslated" | null); "text_lang"?: (string | null); "original_lang"?: (string | null); "stances": Array<components["schemas"]["TeacherStanceView"]>; "marked_messages": Array<components["schemas"]["TeacherMarkedMessageView"]> };
  "TeacherStanceView": { "stance_id": string; "label": string; "confidence": "low" | "medium" | "high"; "message_id": string; "at": number };
  "TeacherStudentView": { "enrollment_id": string; "display_name": string; "kind": "registered" | "guest" | "expired_guest" | "deleted"; "guest_number": (number | null); "last_activity_at": (number | null) };
  "TeacherTranscriptView": { "activity": components["schemas"]["TeacherActivityView"]; "student": components["schemas"]["TeacherStudentView"]; "attempt": (components["schemas"]["TeacherAttemptView"] | null); "translations"?: Record<string, components["schemas"]["TranscriptTranslationItem"]>; "translation"?: (components["schemas"]["TranscriptTranslationState"] | null) };
  "ToggleUpdate": { "enabled": boolean };
  "ToggleView": { "key": string; "name": string; "description": string; "enabled": boolean; "updated_at": (number | null); "updated_by_name": (string | null); "disable_warning": (string | null); "enable_blocked": ("SYSTEM_AI_NOT_CONFIGURED" | "VOICE_AI_NOT_CONFIGURED" | null) };
  "TokenRequest": { "token": string };
  "TranscriptTranslate": { "force": boolean; "retry": boolean; "scope": "transcript" | "analysis" };
  "TranscriptTranslationItem": { "status": "pending" | "ready" | "failed"; "parts": Record<string, string> };
  "TranscriptTranslationState": { "locale": string; "enabled": boolean; "connected": boolean; "available": boolean; "untranslated_count": number; "failed_count": number };
  "TranscriptTranslationView": { "translations": Record<string, components["schemas"]["TranscriptTranslationItem"]>; "translation": components["schemas"]["TranscriptTranslationState"]; "remaining_batches": number };
  "TranslationEdit": { "field": "title" | "scenario" | "name" | "intro"; "text": string; "source_hash": string; "replaces"?: (string | null) };
  "TranslationFieldView": { "field": "title" | "scenario" | "name" | "intro"; "status": "missing" | "stale" | "pending" | "ready" | "failed" | "same"; "origin": ("ai" | "teacher" | "bank" | null); "text": string; "source_hash": string; "previous_text": (string | null); "previous_by_teacher": boolean; "over_limit": boolean; "max_length": number; "editable": boolean };
  "TranslationGenerate": { "force": boolean; "missing_only": boolean };
  "TranslationLocaleView": { "locale": "zh-Hant" | "zh-Hans" | "en" | "es"; "fields": Array<components["schemas"]["TranslationFieldView"]>; "available_actions": Array<"generate" | "regenerate" | "edit"> };
  "TranslationSave": { "fields": Array<components["schemas"]["TranslationEdit"]> };
  "TranslationsView": { "enabled": boolean; "connected": boolean; "locales": Array<components["schemas"]["TranslationLocaleView"]>; "not_rewritten"?: Array<"title" | "scenario" | "name" | "intro"> };
  "TrialRecord": { "title": string; "scenario": string; "count": number; "last_at": number; "latest_trial_id": string };
  "TrialStart": { "topic_id"?: (string | null); "bank_item_id"?: (string | null); "title"?: (string | null); "scenario"?: (string | null); "restart_of"?: (string | null); "material_ids"?: Array<string> };
  "TrialStarted": { "trial_id": string; "resumed": boolean; "materials_expired": boolean };
  "TrialView": { "title": string; "attempt": components["schemas"]["SoloAttemptView"] };
  "UpdateProfile": { "name"?: (string | null); "base_url"?: (string | null); "organization"?: (string | null); "project"?: (string | null); "default_model"?: (string | null); "enabled"?: (boolean | null) };
  "ValidationError": { "loc": Array<(string | number)>; "msg": string; "type": string; "input"?: unknown; "ctx"?: Record<string, unknown> };
  "VerificationDelivery": { "mail_id": string; "delivery_state": string; "expires_at": number };
  "VerificationMailRequest": { "email": string; "next"?: (string | null) };
  "VerificationMailView": { "status": "REQUEST_RECORDED" | "ALREADY_VERIFIED"; "message": string; "delivery"?: (components["schemas"]["VerificationDelivery"] | null) };
  "VerificationStatusDelivery": { "state": string; "provider"?: (string | null); "provider_message_id"?: (string | null); "provider_status"?: (string | null); "attempts"?: (number | null); "created_at"?: (number | null); "updated_at"?: (number | null); "sent_at"?: (number | null); "delivered_at"?: (number | null); "last_error"?: (string | null); "preview_url"?: (string | null) };
  "VerificationStatusView": { "verified": boolean; "email_masked": string; "authority_state": "EMAIL_VERIFICATION" | "FULL_PRODUCT"; "delivery": components["schemas"]["VerificationStatusDelivery"] };
  "VerifiedView": { "status": "VERIFIED" };
  "Viewport": { "w": number; "h": number };
  "VoiceAIInput": { "adapter": string; "model": string; "voice_name": string; "api_key"?: (string | null) };
  "VoiceAIModelsInput": { "adapter": string; "api_key"?: (string | null) };
  "VoiceAIView": { "configured": boolean; "adapter": (string | null); "model": (string | null); "voice_name": (string | null); "key_last4": (string | null); "updated_at": (number | null); "updated_by": ((components["schemas"]["AdminAuthor"] | components["schemas"]["DeployAuthor"]) | null); "voice_mode_enabled": boolean; "voices": Record<string, Array<string>>; "default_voices": Record<string, string> };
  "VoiceConnectionInput": { "adapter": string; "model": string; "voice_name": string; "api_key"?: (string | null) };
  "VoiceConnectionModeInput": { "mode": "system" | "own" };
  "VoiceConnectionModelsInput": { "adapter": string; "api_key"?: (string | null) };
  "VoiceConnectionModelsView": { "models": Array<components["schemas"]["ModelOption"]> };
  "VoiceConnectionView": { "mode": "system" | "own"; "configured": boolean; "adapter": (string | null); "model": (string | null); "voice_name": (string | null); "key_last4": (string | null); "key_usable": boolean; "platform_enabled": boolean; "system_available": boolean; "voices": Record<string, Array<string>>; "default_voices": Record<string, string>; "updated_at"?: (number | null) };
  "VoiceReportView": { "days": number; "costed": boolean; "sessions": Array<components["schemas"]["VoiceSessionView"]>; "totals": components["schemas"]["VoiceTotalsView"] };
  "VoiceSessionView": { "at": number; "username": (string | null); "endpoint": string; "model": (string | null); "input_tokens": number; "output_tokens": number; "audio_input_tokens": number; "audio_output_tokens": number; "cost": (number | null) };
  "VoiceTotalsView": { "sessions": number; "input_tokens": number; "output_tokens": number; "cost": (number | null) };
} }

export interface requestComponents { schemas: {
  "AIConnectionInput": { "adapter": string; "model": string; "api_key"?: (string | null); "base_url"?: (string | null); "name"?: (string | null); "effort"?: ("low" | "medium" | "high" | null) };
  "AIConnectionModeInput": { "mode": "system" | "own" };
  "AIConnectionModelsInput": { "adapter": string; "api_key"?: (string | null); "base_url"?: (string | null) };
  "AIConnectionModelsView": { "models": Array<requestComponents["schemas"]["ModelOption"]> };
  "AIConnectionOwnView": { "adapter": string; "model": string; "base_url": (string | null); "name": string; "key_last4": (string | null); "enabled": boolean; "key_usable": boolean; "effort": "low" | "medium" | "high"; "effort_adjustable": boolean; "updated_at"?: (number | null) };
  "AIConnectionSystemView": { "available": boolean; "model": (string | null); "effort": ("low" | "medium" | "high" | null); "effort_adjustable": boolean };
  "AIConnectionTestView": { "ok"?: true };
  "AIConnectionUsageView": { "status": "ok" | "unsupported" | "failed" | "none"; "adapter": (string | null); "used": (number | null); "limit": (number | null); "remaining": (number | null); "limit_reset": ("daily" | "weekly" | "monthly" | null) };
  "AIConnectionView": { "mode": "system" | "own"; "system": requestComponents["schemas"]["AIConnectionSystemView"]; "own": (requestComponents["schemas"]["AIConnectionOwnView"] | null) };
  "AISettingsView": { "default_profile_id": (string | null); "fallback_profile_id": (string | null); "model_matrix": Record<string, string>; "budgets": Record<string, unknown>; "revision": number };
  "AIStudentCreatedView": { "account_id": string; "membership_id": string; "alias": string; "persona_id": string; "model": string; "provider_profile_id"?: (string | null) };
  "AccountView": { "id": string; "username": string; "email": string; "email_masked"?: string; "verified": boolean; "authority_state"?: "EMAIL_VERIFICATION" | "FULL_PRODUCT"; "verification_delivery"?: (requestComponents["schemas"]["VerificationDelivery"] | null); "csrf_token": string; "points": number; "achievements": Array<string>; "locale"?: ("zh-Hant" | "zh-Hans" | "en" | "es" | null); "kind"?: "guest" | "expired_guest" | "registered" | "deleted"; "account_role": "student" | "teacher"; "is_admin"?: boolean; "guest_expires_at"?: (number | null); "display_name"?: string; "avatar_updated_at"?: (number | null) };
  "ActivityDetailsUpdate": { "title"?: (string | null); "ends_at"?: (number | null) };
  "ActivityDraft": { "title": string; "scenario": string; "starts_at"?: (number | null); "ends_at": number };
  "ActivityDraftGenerated": { "title": string; "scenario": string; "sources": Array<requestComponents["schemas"]["ActivityDraftSource"]>; "suggestion"?: (string | null) };
  "ActivityDraftMaterials": { "texts"?: Array<string>; "urls"?: Array<string>; "files"?: Array<string> };
  "ActivityDraftSource": { "kind": "file" | "text" | "url" | "search"; "index": number; "name": string; "url"?: (string | null); "outlet"?: (string | null); "ok": boolean; "note"?: ("truncated" | "empty" | "unreadable" | "scanned" | "encrypted" | "too_many_images" | "blocked" | "timeout" | "too_large" | "unsupported" | "fetch_failed" | "not_used" | null); "chars"?: (number | null) };
  "ActivityExpansion": { "stances": Array<requestComponents["schemas"]["Stance"]>; "tutor_goal": string; "probe_hints": Array<string>; "reasons"?: Array<requestComponents["schemas"]["Reason"]> };
  "ActivityJoin": { "display_name": string };
  "ActivityJoinPreview": { "activity_id": string; "title": string; "course_id": string; "course_name": string; "teacher_name": string; "starts_at": number; "ends_at": number; "status": "scheduled" | "open" | "ended"; "already_enrolled": boolean; "default_display_name": string; "allow_guest": boolean; "progress"?: "not_started" | "in_progress" | "completed" };
  "ActivityJoinResult": { "course_id": string; "activity_id": string; "enrolled_now": boolean };
  "ActivityMaterialChoice": { "id": string; "visible": boolean };
  "ActivityMaterialLink": { "url": string };
  "ActivityMaterialList": { "items": Array<requestComponents["schemas"]["ActivityMaterialView"]> };
  "ActivityMaterialReader": { "id": string; "title": string; "url": (string | null); "fetched_at": (number | null); "paragraphs": Array<string> };
  "ActivityMaterialSelection": { "items": Array<requestComponents["schemas"]["ActivityMaterialChoice"]> };
  "ActivityMaterialUpload": { "file": string };
  "ActivityMaterialView": { "id": string; "kind": "pdf" | "youtube" | "link"; "display": "pdf" | "youtube" | "embed" | "reader"; "title": string; "source": string; "url": (string | null); "video_id": (string | null); "page_count": (number | null); "visible": boolean; "readable": boolean };
  "ActivityNotice": { "id": string; "title": string; "content": string; "time": number; "read": boolean; "pop_up": boolean; "type"?: "activity"; "course_name": string; "activity_id": string; "activity_name": string; "ended": boolean };
  "ActivityStudentCard": { "id": string; "title": string; "status": "scheduled" | "open" | "ended"; "starts_at": number; "ends_at": number; "progress"?: "not_started" | "in_progress" | "completed" };
  "ActivityStudentList": { "role": "student"; "items": Array<requestComponents["schemas"]["ActivityStudentCard"]> };
  "ActivityTeacherCard": { "id": string; "title": string; "translated_title"?: (string | null); "status": "draft" | "scheduled" | "open" | "ended"; "locked": boolean; "has_unpublished_changes": boolean; "starts_at": (number | null); "ends_at": (number | null); "available_actions": Array<"update" | "update_details" | "publish" | "start_now" | "end_now" | "copy" | "delete">; "enrolled"?: (number | null); "started"?: (number | null); "done"?: (number | null) };
  "ActivityTeacherList": { "role": "teacher"; "items": Array<requestComponents["schemas"]["ActivityTeacherCard"]> };
  "ActivityTeacherView": { "id": string; "course_id": string; "status": "draft" | "scheduled" | "open" | "ended"; "locked": boolean; "has_unpublished_changes": boolean; "revision": (number | null); "draft": requestComponents["schemas"]["ActivityDraft"]; "translated_title"?: (string | null); "draft_version": string; "expansion": (requestComponents["schemas"]["ActivityExpansion"] | null); "starts_at": (number | null); "ends_at": (number | null); "available_actions": Array<"update" | "update_details" | "publish" | "start_now" | "end_now" | "copy" | "delete"> };
  "ActivityTransition": { "draft_version"?: (string | null) };
  "AddAIStudents": { "action_id": string; "count": number; "model"?: string; "provider_profile_id"?: (string | null) };
  "AddAIStudentsReceipt": { "status": string; "action_id": string; "seq": number; "room_id": string; "created": Array<requestComponents["schemas"]["AIStudentCreatedView"]>; "roster_digest": string };
  "AdminAuthor": { "kind"?: "admin"; "name": string };
  "AdminCreate": { "username": string };
  "AdminView": { "account_id": string; "username": string; "display_name": string; "account_role": string; "is_you": boolean };
  "AnalysisEdgeView": { "source": string; "target": string; "type": "supports" | "challenges" | "qualifies" | "revises"; "provenance": "student_selected_relation" | "confirmation_snapshot" };
  "AnalysisGroupView": { "id": string; "label": string; "phase": string; "snapshot_id": string; "settlement": requestComponents["schemas"]["SettlementView"]; "persons": Array<requestComponents["schemas"]["AnalysisPersonView"]>; "nodes": Array<requestComponents["schemas"]["AnalysisNodeView"]>; "edges": Array<requestComponents["schemas"]["AnalysisEdgeView"]>; "tree_projection": Array<requestComponents["schemas"]["AnalysisTreeNodeView"]>; "roots": Array<string>; "stances": Array<requestComponents["schemas"]["GroupStanceView"]> };
  "AnalysisNodeView": { "id": string; "person_id": string; "nickname": string; "text": string; "at": number; "sequence": number; "stage": string; "question_index": number; "kind": "statement" | "post_ack_observation" | "confirmed_viewpoint"; "provenance": "student_original_quote" | "student_explicit_confirmation"; "visibility"?: ("personal" | "stage" | "group_shared" | null); "summary_digest"?: (string | null) };
  "AnalysisPersonView": { "id": string; "nickname": string; "confirmed": boolean; "confirmation_digest": (string | null); "timeline": Array<requestComponents["schemas"]["AnalysisNodeView"]>; "metrics": (requestComponents["schemas"]["SoloMetricsView"] | null); "marks": Array<"danger_tendency" | "malicious_off_topic">; "mark_message_ids": Array<string> };
  "AnalysisTranslate": { "force"?: boolean; "retry"?: boolean };
  "AnalysisTranslationView": { "label_translations": Record<string, requestComponents["schemas"]["LabelTranslationView"]>; "student_translations": Record<string, Record<string, requestComponents["schemas"]["TranscriptTranslationItem"]>>; "translation": requestComponents["schemas"]["TranscriptTranslationState"]; "remaining_batches": number };
  "AnalysisTreeNodeView": { "id": string; "parent": (string | null); "cross_references": Array<requestComponents["schemas"]["AnalysisEdgeView"]> };
  "AnnouncementInput": { "audience": "all" | "teacher" | "student"; "title": string; "content": string; "maintenance_date"?: (string | null); "maintenance_start"?: (string | null); "maintenance_end"?: (string | null) };
  "AnnouncementNotice": { "id": string; "title": string; "content": string; "time": number; "read": boolean; "pop_up": boolean; "type"?: "announcement"; "maintenance": (requestComponents["schemas"]["MaintenanceWindow"] | null) };
  "AnnouncementView": { "audience": "all" | "teacher" | "student"; "title": string; "content": string; "maintenance_date"?: (string | null); "maintenance_start"?: (string | null); "maintenance_end"?: (string | null); "id": string; "published_by": string; "published_by_username": (string | null); "published_at": number };
  "AttachScript": { "action_id": string; "script_id"?: (string | null); "document"?: (Record<string, unknown> | null) };
  "AttachedScriptView": { "id": string; "revision": number; "document": Record<string, unknown>; "classroom_id": string };
  "AvatarUpload": { "mime": "image/jpeg" | "image/png"; "data_base64": string };
  "BankImportResult": { "id": string; "revision": number; "question_id": string; "document": requestComponents["schemas"]["ScriptDocument"] };
  "BankMutation": { "action_id": string };
  "BankQuestionDetail": { "id": string; "title": string; "tags": Array<string>; "scenario_excerpt": string; "option_count": number; "author": (string | null); "mine": boolean; "published_at": number; "revision": number; "source_script_id"?: (string | null); "source_question_id"?: (string | null); "question": requestComponents["schemas"]["Question"] };
  "BankQuestionSummary": { "id": string; "title": string; "tags": Array<string>; "scenario_excerpt": string; "option_count": number; "author": (string | null); "mine": boolean; "published_at": number; "revision": number; "source_script_id"?: (string | null); "source_question_id"?: (string | null) };
  "BankSearchResult": { "items": Array<requestComponents["schemas"]["BankQuestionSummary"]>; "total": number; "offset": number; "limit": number };
  "BankUnpublishResult": { "id": string; "status": string };
  "ChangePasswordRequest": { "current_password": string; "new_password": string };
  "ChangePasswordView": { "status": "PASSWORD_CHANGED" };
  "ChartSemanticsView": { "sunburst": string; "sankey": string; "graph": string; "heatmap": string; "timeline": string };
  "CitationSourceView": { /** ID of the student message whose exact text contains quote. */ "message_id": string; /** Exact, unnormalised substring of the referenced SoloMessageView.text. */ "quote": string; /** Zero-based inclusive offset in UTF-16 code units to quote's first exact occurrence in SoloMessageView.text. */ "start": number; /** Zero-based exclusive offset in UTF-16 code units into SoloMessageView.text; text.slice(start, end) equals quote. */ "end": number };
  "ClassroomAISettingsView": { "default_profile_id"?: (string | null); "fallback_profile_id"?: (string | null); "model_matrix"?: Record<string, string>; "scenario_overrides"?: Record<string, unknown>; "budgets"?: Record<string, unknown>; "revision"?: number };
  "ClassroomActionReceipt": { "status": string; "action_id": string; "seq": number; "room_id"?: (string | null) };
  "ClassroomBatchView": { "id": string; "classroom_id": string; "batch_id": string; "code": (string | null) };
  "ClassroomEventPage": { "events": Array<requestComponents["schemas"]["ClassroomEventView"]>; "latest_seq": number; "more": boolean };
  "ClassroomEventView": { "seq": number; "type": string; "payload": Record<string, unknown> };
  "ClearAIStudents": { "action_id": string };
  "ClearAIStudentsReceipt": { "status": string; "action_id": string; "seq": number; "room_id": string; "removed": number; "roster_digest": string };
  "Command": { "action_id": string; "kind": "start" | "draft" | "answer" | "barrage" | "focus_message" | "next" | "end" | "approve_question" | "regenerate_question" | "personal_summary"; "data"?: Record<string, unknown> };
  "Configure": { "action_id": string; "expected_roster_digest": string; "group_count": number; "members_per_group": number; "assignments"?: Record<string, number>; "avatar_pack_id"?: string };
  "ConfirmViewpointBody": { "summary_digest": string };
  "ConnectionTestView": { "status": "READY"; "provider_profile_id": string; "adapter": "openrouter" | "openai" | "anthropic" | "gemini" | "openai-compatible"; "model_count": number; "sample": Array<requestComponents["schemas"]["DiscoveredModel"]>; "observed_at": number };
  "CourseCreate": { "name": string; "teacher_name": string; "intro"?: string; "goals"?: string };
  "CourseJoin": { "code": string; "display_name": string };
  "CourseLearningCard": { "id": string; "name": string; "teacher_name": string; "open_activity_count": number; "highlight": (requestComponents["schemas"]["ActivityStudentCard"] | null) };
  "CourseLists": { "teaching": Array<requestComponents["schemas"]["CourseTeachingCard"]>; "learning": Array<requestComponents["schemas"]["CourseLearningCard"]> };
  "CourseStudentView": { "role": "student"; "id": string; "name": string; "teacher_name": string; "intro": string; "code": (string | null); "display_name": string; "original_name"?: (string | null); "original_intro"?: (string | null); "intro_origin"?: ("ai" | "teacher" | "bank" | null); "intro_lang"?: (string | null); "original_intro_lang"?: (string | null) };
  "CourseTeacherView": { "role": "teacher"; "id": string; "name": string; "translated_name"?: (string | null); "teacher_name": string; "intro": string; "goals": string; "code": string; "code_enabled": boolean; "allow_guest": boolean; "student_count": number; "activity_count": number; "available_actions": Array<"update" | "rotate_code" | "disable_code" | "enable_code" | "create_activity" | "delete"> };
  "CourseTeachingCard": { "id": string; "name": string; "translated_name"?: (string | null); "teacher_name": string; "code": string; "code_enabled": boolean; "student_count": number; "activity_count": number; "open_activity_count": number; "last_activity_created_at": (number | null) };
  "CourseUpdate": { "name"?: (string | null); "teacher_name"?: (string | null); "intro"?: (string | null); "goals"?: (string | null); "allow_guest"?: (boolean | null) };
  "CreateBatch": { "action_id": string; "script_id": string };
  "CreateClassroom": { "action_id": string; "title": string };
  "CreateProfile": { "name": string; "adapter": string; "base_url"?: (string | null); "organization"?: (string | null); "project"?: (string | null); "default_model": string; "credential_mode"?: "PERSISTENT" | "SESSION"; "credential"?: (string | null) };
  "CreateRoom": { "script_id": string };
  "CredentialUpdate": { "credential": string; "credential_mode": "PERSISTENT" | "SESSION" };
  "DecisionFactorCountView": { "factor_id": string; "factor_label": (string | null); "student_count": number };
  "DecisionFactorView": { "factor_id": string; "factor_label": (string | null); "sources": Array<requestComponents["schemas"]["DecisionSourceView"]> };
  "DecisionFactorsView": { "activity_id": string; "revision_id": (string | null); "taxonomy_source": "catalog" | "activity"; "taxonomy_version": string; "factors": Array<requestComponents["schemas"]["FactorOptionView"]>; "stance_space": Array<requestComponents["schemas"]["FactorStanceOptionView"]>; "stances": Array<requestComponents["schemas"]["FactorStanceView"]>; "students": Array<requestComponents["schemas"]["FactorStudentView"]>; "label_translations"?: Record<string, requestComponents["schemas"]["LabelTranslationView"]>; "student_translations"?: Record<string, Record<string, requestComponents["schemas"]["TranscriptTranslationItem"]>>; "translation"?: (requestComponents["schemas"]["TranscriptTranslationState"] | null) };
  "DecisionSourceView": { /** ID of the student message whose exact text contains quote. */ "message_id": string; /** Exact, unnormalised substring of the referenced SoloMessageView.text. */ "quote": string; /** Zero-based inclusive offset in UTF-16 code units to quote's first exact occurrence in SoloMessageView.text. */ "start": number; /** Zero-based exclusive offset in UTF-16 code units into SoloMessageView.text; text.slice(start, end) equals quote. */ "end": number; "method": "tutor" | "rule" };
  "DeleteAccountCoursesView": { "can_delete": boolean; "courses": Array<string> };
  "DeleteAccountRequest": { "username": string };
  "DeleteAccountView": { "status": "ACCOUNT_DELETED" };
  "DemoAccountView": { "username": string; "role": "teacher" | "student" };
  "DemoLoginView": { "password": string; "accounts": Array<requestComponents["schemas"]["DemoAccountView"]> };
  "DeployAuthor": { "kind"?: "deploy" };
  "DiscoveredModel": { "id": string; "name": (string | null); "pricing"?: unknown; "supported_parameters": Array<string>; "structured_outputs": (boolean | null); "reasoning": (Record<string, unknown> | null) };
  "EvalCaseView": { "id": string; "category": string; "messages": Array<string>; "locale": string; "runs": number; "schema": (number | null); "move": (number | null); "flags": (number | null); "check": (number | null); "language": (number | null); "leaked": number; "notes": Array<string> };
  "EvalMeasureView": { "key": "schema" | "flags" | "move" | "check" | "language" | "citations"; "rate": (number | null); "count": number };
  "EvalReportView": { "scenario": string; "tutor_goal": string; "days": number; "runs": number; "leaked": number; "totals": Array<requestComponents["schemas"]["EvalMeasureView"]>; "cases": Array<requestComponents["schemas"]["EvalCaseView"]> };
  "FactorOptionView": { "factor_id": string; "factor_label": (string | null) };
  "FactorScenarioView": { "scenario_index": number; "current_position": string; "stance_id": (string | null); "stance_label": (string | null); "evidence_status": "classified" | "no_verified_quote" | "unclassified"; "factors": Array<requestComponents["schemas"]["DecisionFactorView"]> };
  "FactorStanceOptionView": { "stance_id": string; "stance_label": string };
  "FactorStanceView": { "stance_id": (string | null); "stance_label": (string | null); "student_count": number; "classified_count": number; "factors": Array<requestComponents["schemas"]["DecisionFactorCountView"]> };
  "FactorStudentView": { "enrollment_id": string; "display_name": string; "scenarios": Array<requestComponents["schemas"]["FactorScenarioView"]> };
  "FeaturesView": { "group_mode": boolean; "voice_mode"?: boolean };
  "FeedbackCreate": { "kind"?: ("problem" | "suggestion" | "other" | null); "message": string; "contact"?: (string | null); "page": string; "viewport": requestComponents["schemas"]["Viewport"]; "locale": string; "screenshot"?: (requestComponents["schemas"]["ScreenshotUpload"] | null) };
  "FeedbackCreated": { "id": string };
  "FeedbackItem": { "id": string; "created_at": number; "kind": ("problem" | "suggestion" | "other" | null); "message": string; "contact": (string | null); "page": string; "viewport_w": number; "viewport_h": number; "locale": string; "user_agent": string; "release_id": string; "identity": "teacher" | "student" | "guest" | "anonymous"; "account_kind": ("registered" | "guest" | "expired_guest" | "deleted" | null); "account_name": (string | null); "has_screenshot": boolean };
  "FeedbackPage": { "items": Array<requestComponents["schemas"]["FeedbackItem"]>; "page": number; "has_more": boolean };
  "FeedbackScreenshot": { "mime": "image/png" | "image/jpeg" | "image/webp"; "data_base64": string };
  "FinalSummaryPointView": { "text": string; "sources": Array<requestComponents["schemas"]["CitationSourceView"]> };
  "FinalSummaryView": { "points": Array<requestComponents["schemas"]["FinalSummaryPointView"]>; "trajectory": Array<requestComponents["schemas"]["FinalTrajectoryStepView"]>; "final_position": string; "reasoning_style": string; "open_question": string };
  "FinalTrajectoryStepView": { "position": string; "shift_reason": string; "sources": Array<requestComponents["schemas"]["CitationSourceView"]> };
  "GroupActionReceipt": { "status": string; "action_id": string; "seq": number; "room_id"?: (string | null) };
  "GroupAnalysisView": { "schema": "socrates/group-analysis/v1"; "classroom_id": string; "title": string; "groups": Array<requestComponents["schemas"]["AnalysisGroupView"]>; "basis": "attributed_original_quotes"; "identity": "nickname_and_classroom_scoped_pseudonym"; "chart_semantics": requestComponents["schemas"]["ChartSemanticsView"] };
  "GroupCollectionView": { "kind": "GroupCollection"; "id": string; "role": "teacher" | "student"; "route"?: (Record<string, string> | null); "title"?: (string | null); "phase"?: (string | null); "code"?: (string | null); "asset_classroom_id"?: (string | null); "ai_settings"?: (requestComponents["schemas"]["ClassroomAISettingsView"] | null); "features"?: (Record<string, unknown> | null); "roster"?: Array<Record<string, unknown>>; "roster_digest"?: (string | null); "configuration"?: (Record<string, unknown> | null); "groups"?: Array<Record<string, unknown>>; "available_actions"?: Array<string>; "unavailable_actions"?: Record<string, string> };
  "GroupCommand": { "action_id": string; "kind": string; "data"?: Record<string, unknown> };
  "GroupMemberIdentityView": { "username": string; "scope": "teacher_hover_only" };
  "GroupMetaView": { "id": string; "number": number; "label": string };
  "GroupRunView": { "kind": "GroupRun"; "id": string; "role": "teacher" | "student"; "seq": number; "title": string; "phase": string; "deadline_at": (number | null); "member_id": (string | null); "members": Array<Record<string, unknown>>; "runtime_mode": string; "session_batch_id": string; "group_label": string; "classroom_id": string; "question": (requestComponents["schemas"]["PublicQuestion"] | null); "transcript": Array<Record<string, unknown>>; "arguments": Array<Record<string, unknown>>; "edges": Array<Record<string, unknown>>; "settlement": Record<string, unknown>; "confirmed_members": Array<string>; "my_summary": (Record<string, unknown> | null); "avatar_pack_id": string; "source_mode": string; "focus_notice"?: unknown; "personal"?: (Record<string, unknown> | null); "available_actions"?: Array<string>; "unavailable_actions"?: Record<string, string>; "personal_progress"?: (Record<string, unknown> | null); "personal_overview"?: (Array<Record<string, unknown>> | null) };
  "GroupStanceView": { "question_index": number; "question_id": string; "question_title": string; "run_id": string; "run_phase": string; "basis": "personal_baseline"; "members": number; "confirmed": number; "unconfirmed": number; "unconfirmed_by_status": Record<string, number>; "options": Array<requestComponents["schemas"]["StanceOptionView"]>; "differing": boolean };
  "GroupStartReceipt": { "status": string; "action_id": string; "seq": number; "room_id"?: (string | null); "groups": Array<requestComponents["schemas"]["GroupMetaView"]>; "snapshot_id": string };
  "GuestActivityJoin": { "nickname": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" };
  "GuestCourseJoin": { "code": string; "nickname": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" };
  "GuestExpiryNotice": { "id": string; "title": string; "content": string; "time": number; "read": boolean; "pop_up": boolean; "type"?: "guest_expiry"; "guest_expires_at": number };
  "GuestJoin": { "nickname": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" };
  "GuestJoinResult": { "account": requestComponents["schemas"]["AccountView"]; "course_id": string; "activity_id": (string | null); "activity_status": ("scheduled" | "open" | "ended" | null) };
  "GuestUpgrade": { "username": string; "email": string; "password": string; "next"?: (string | null) };
  "HTTPValidationError": { "detail"?: Array<requestComponents["schemas"]["ValidationError"]> };
  "ImportQuestion": { "action_id": string; "script_id": string };
  "InteractionCountView": { "kind": "request" | "model"; "name": string; "count": number; "last_at": number };
  "InteractionExportView": { "days": number; "records": Array<requestComponents["schemas"]["InteractionRecordView"]> };
  "InteractionLogView": { "days": number; "enabled": boolean; "total": number; "subjects": number; "counts": Array<requestComponents["schemas"]["InteractionCountView"]> };
  "InteractionRecordView": { "at": number; "kind": "request" | "model"; "name": string; "subject": (string | null); "outcome": string; "latency_ms": (number | null); "data": Record<string, unknown> };
  "JoinPreview": { "course_id": string; "name": string; "teacher_name": string; "already_enrolled": boolean; "default_display_name": string; "open_activity_title": (string | null); "allow_guest": boolean };
  "JoinRoom": { "code": string; "alias": string; "avatar"?: string };
  "LabelTranslationView": { "status": "pending" | "ready" | "failed"; "text": string; "origin": "bank" | "ai" };
  "LegacyGroupView": { "kind": "Legacy"; "id": string };
  "LibraryClassroomDetailView": { "id": string; "title": string; "revision": number; "assets": Record<string, unknown>; "scripts": Array<Record<string, unknown>>; "sessions": Array<Record<string, unknown>>; "lessons": Array<Record<string, unknown>> };
  "LibraryClassroomView": { "id": string; "title": string; "revision": number };
  "LocaleUpdate": { "locale": "zh-Hant" | "zh-Hans" | "en" | "es" };
  "Login": { "login": string; "password": string };
  "LoginView": { "id": string; "username": string; "email": string; "email_masked"?: string; "verified": boolean; "authority_state"?: "EMAIL_VERIFICATION" | "FULL_PRODUCT"; "verification_delivery"?: (requestComponents["schemas"]["VerificationDelivery"] | null); "csrf_token": string; "points": number; "achievements": Array<string>; "locale"?: ("zh-Hant" | "zh-Hans" | "en" | "es" | null); "kind"?: "guest" | "expired_guest" | "registered" | "deleted"; "account_role": "student" | "teacher"; "is_admin"?: boolean; "guest_expires_at"?: (number | null); "display_name"?: string; "avatar_updated_at"?: (number | null); "guest_merge": "MERGED" | "NONE" | "REFUSED_TEACHER" };
  "MailRequest": { "email": string };
  "MailRequestView": { "status": "REQUEST_RECORDED"; "message": string };
  "MaintenanceWindow": { "date": string; "start": string; "end": string };
  "MemberView": { "id": string; "alias": string; "avatar": string; "seat": number; "online": boolean; "points": number; "achievements": Array<string>; "username"?: (string | null); "actor_type"?: "human" | "llm_student"; "persona_id"?: (string | null) };
  "ModelDiscoveryView": { "provider_profile_id": string; "adapter": "openrouter" | "openai" | "anthropic" | "gemini" | "openai-compatible"; "models": Array<requestComponents["schemas"]["DiscoveredModel"]>; "manual_model_id_allowed": boolean; "observed_at": number };
  "ModelOption": { "id": string; "name": string; "provider": (string | null); "free": boolean; "effort_adjustable"?: boolean };
  "NotificationReadInput": { "id": string };
  "Option": { "id": string; "text": string };
  "OtherSuggestionRequest": { "question_id": string; "title": string; "scenario": string; "existing_options"?: Array<string>; "room_id"?: (string | null) };
  "OtherSuggestionView": { "suggestion_text": string; "suggestion_id": string; "suggestion_model"?: (string | null); "suggestion_provider": string; "provider_profile_id"?: (string | null); "classroom_owner_id"?: (string | null) };
  "PasswordResetView": { "status": "PASSWORD_RESET" };
  "PersonalSummaryView": { "current_position": string; "reason_summary": string; "relevant_conditions": Array<string>; "unresolved_issue": string; "principle_note"?: string; "sources"?: Array<requestComponents["schemas"]["CitationSourceView"]> };
  "PracticeDialogue": { "activity_id": string; "attempt_id": string; "topic_id": string; "title": string; "body": string; "category": ("life" | "honesty" | "self" | "tech" | null); "status": "in_progress" | "completed"; "created_at": number; "updated_at": number; "available_actions": Array<"delete">; "conclusion"?: (string | null); "conclusion_unconfirmed"?: boolean };
  "PracticeList": { "dialogues": Array<requestComponents["schemas"]["PracticeDialogue"]>; "quota": requestComponents["schemas"]["PracticeQuota"] };
  "PracticeQuota": { "limit": number; "used_today": number; "remaining": number };
  "PracticeStart": { "bank_item_id": string };
  "PracticeStarted": { "activity_id": string; "attempt_id": string; "resumed"?: boolean };
  "PracticeTopic": { "id": string; "title": string; "body": string; "category": "life" | "honesty" | "self" | "tech"; "recommended": boolean };
  "ProfileDeletedView": { "status": "DELETED"; "profile_id": string };
  "ProfileUpdate": { "display_name": string };
  "ProfileView": { "id": string; "name": string; "adapter": "openrouter" | "openai" | "anthropic" | "gemini" | "openai-compatible"; "base_url": (string | null); "organization": (string | null); "project": (string | null); "default_model": string; "credential_mode": "PERSISTENT" | "SESSION"; "has_credential": boolean; "secret_last4": (string | null); "enabled": boolean; "metadata": Record<string, unknown>; "updated_at": number };
  "PublicActivityPreview": { "course_name": string; "allow_guest": boolean; "status": "scheduled" | "open" | "ended" };
  "PublicConfigView": { "google_cse_id": string; "search_scope": string; "search_state": string; "debug_mode": boolean; "demo_login"?: (requestComponents["schemas"]["DemoLoginView"] | null); "features": requestComponents["schemas"]["FeaturesView"] };
  "PublicJoinPreview": { "course_name": string; "allow_guest": boolean };
  "PublicQuestion": { "id": string; "title": string; "scenario": string; "options": Array<requestComponents["schemas"]["Option"]>; "duration_seconds"?: number; "argument_required"?: boolean; "tutor_goal"?: string; "probe_hints"?: Array<string>; "max_focus_turns"?: number; "focus_response_seconds"?: number; "sender_point_cap"?: number; "receiver_point_cap"?: number; "max_personal_turns"?: number; "personal_seconds"?: number };
  "Publish": { "action_id": string; "script_id": string; "question_id": string; "title"?: (string | null); "tags"?: Array<string> };
  "Question": { "id": string; "title": string; "scenario": string; "options": Array<requestComponents["schemas"]["Option"]>; "duration_seconds"?: number; "argument_required"?: boolean; "tutor_goal"?: string; "probe_hints"?: Array<string>; "max_focus_turns"?: number; "focus_response_seconds"?: number; "sender_point_cap"?: number; "receiver_point_cap"?: number; "max_personal_turns"?: number; "personal_seconds"?: number; "scenario_ai"?: (requestComponents["schemas"]["ScenarioAI"] | null) };
  "RadarDimensionUpdate": { "name": string };
  "RadarDimensionView": { "index": number; "name": string; "low_pole": string; "high_pole": string; "source": "embedding" | "llm" };
  "RadarScoreView": { "dimension_index": number; "score": number; "sources": Array<requestComponents["schemas"]["CitationSourceView"]> };
  "RadarStudentView": { "student_id": string; "display_name": string; "scores": Array<requestComponents["schemas"]["RadarScoreView"]> };
  "RadarView": { "dimensions": Array<requestComponents["schemas"]["RadarDimensionView"]>; "students": Array<requestComponents["schemas"]["RadarStudentView"]> };
  "Reaction": { "action_id": string; "kind": "heart" | "like" | "gift"; "focus_id": string; "turn_index": number };
  "ReadinessView": { "status": "ready"; "database": "connected"; "runtime": "classroom" };
  "Reason": { "id": string; "label": string; "description": string };
  "Register": { "username": string; "email": string; "password": string; "account_role"?: ("student" | "teacher" | null); "next"?: (string | null) };
  "ResendWebhookView": { "status": "RECORDED"; "matched": boolean; "provider_status"?: (string | null) };
  "ResetRequest": { "token": string; "password": string };
  "RevisionView": { "schema": "socrates/revision/v1"; "source_sha": string; "worktree_sha256": string; "environment": string; "feature_revision": number; "provider_profiles": boolean; "classroom_owner_routing": boolean; "observed_at": number };
  "RoomBudgetView": { "live_llm_call_budget": number; "used": number };
  "RoomSummary": { "id": string; "title": string; "phase": string; "teacher": boolean };
  "RoomView": { "id": string; "code": (string | null); "title": string; "role": "teacher" | "student"; "member_id": (string | null); "phase": string; "seq": number; "server_now": number; "deadline_at": (number | null); "question": (requestComponents["schemas"]["PublicQuestion"] | null); "question_index": number; "question_run_id": (string | null); "question_count": number; "members": Array<requestComponents["schemas"]["MemberView"]>; "my_draft": (Record<string, unknown> | null); "my_answer": (Record<string, unknown> | null); "distribution": Array<Record<string, unknown>>; "focus": (Record<string, unknown> | null); "transcript": Array<Record<string, unknown>>; "preview": (requestComponents["schemas"]["PublicQuestion"] | null); "summaries": Record<string, unknown>; "available_actions": Array<string>; "source_mode": string; "last_error": (string | null) };
  "SampleQuestionDraft": { "id": string; "title": string; "scenario": string; "options"?: Array<requestComponents["schemas"]["Option"]>; "duration_seconds"?: number; "argument_required"?: boolean; "tutor_goal"?: string; "probe_hints"?: Array<string>; "max_focus_turns"?: number; "focus_response_seconds"?: number; "sender_point_cap"?: number; "receiver_point_cap"?: number; "max_personal_turns"?: number; "personal_seconds"?: number };
  "SampleQuestionSet": { "title": string; "questions": Array<requestComponents["schemas"]["SampleQuestionDraft"]> };
  "ScenarioAI": { "provider_profile_id": string; "model": string };
  "ScenarioTranslationView": { "translating": boolean };
  "ScreenshotUpload": { "mime": string; "data_base64": string };
  "ScriptAssistRequest": { "request": string; "document"?: Record<string, unknown>; "question_index"?: (number | null); "script_id"?: (string | null) };
  "ScriptAssistView": { "question": requestComponents["schemas"]["PublicQuestion"]; "question_index": (number | null); "rationale": string; "model": (string | null); "provider": (string | null) };
  "ScriptDocument": { "title": string; "mode"?: "static" | "dynamic"; "questions": Array<requestComponents["schemas"]["Question"]>; "max_questions"?: number; "preview_seconds"?: number; "live_llm_call_budget"?: number };
  "ScriptRevisionView": { "id": string; "revision": number };
  "ScriptSave": { "document": requestComponents["schemas"]["ScriptDocument"]; "expected_revision"?: (number | null) };
  "ScriptView": { "id": string; "revision": number; "document": Record<string, unknown> };
  "SendMessageBody": { "text": string; "revise_hint"?: ("stance" | "reason" | "condition" | "changed_mind" | null); "send_id"?: (string | null); "scenario_text"?: (string | null) };
  "SettingsUpdate": { "default_profile_id"?: (string | null); "fallback_profile_id"?: (string | null); "model_matrix"?: Record<string, string>; "budgets"?: Record<string, unknown>; "active_room_id"?: (string | null) };
  "SettlementView": { "state": "EXPLORING" | "CURRENT_PHASE_FINISHING" | "FINAL_STAGE" | "SETTLED"; "latched_at"?: (number | null); "latched_phase"?: (string | null); "final_stage_count"?: (number | null); "started_at"?: (number | null); "settled_at"?: (number | null); "ended_by"?: ("system" | "teacher" | null); "end_reason"?: ("final_stage_complete" | "teacher_force_end" | null); "incomplete_members"?: (Array<string> | null); "member_status"?: (Record<string, "confirmed" | "incomplete"> | null) };
  "SignedOutView": { "status": "SIGNED_OUT" };
  "SoloActivityAnalysisView": { "activity_id": string; "title": string; "course_id": string; "course_name": string; "status": "draft" | "scheduled" | "open" | "ended"; "ends_at": (number | null); "generated_at": number; "revision_id": (string | null); "summary": requestComponents["schemas"]["SoloAnalysisSummaryView"]; "students": Array<requestComponents["schemas"]["SoloAnalysisStudentView"]> };
  "SoloActivityProgressView": { "activity_id": string; "title": string; "course_id": string; "course_name": string; "original_title"?: (string | null); "original_course_name"?: (string | null); "status": "draft" | "scheduled" | "open" | "ended"; "ends_at": (number | null); "generated_at": number; "summary": requestComponents["schemas"]["SoloProgressSummaryView"]; "students": Array<requestComponents["schemas"]["SoloStudentProgressView"]> };
  "SoloActivityView": { "activity_id": string; "title": string; "course_id": string; "course_name": string; "status": "scheduled" | "open" | "ended"; "starts_at": (number | null); "ends_at": number; "attempt": (requestComponents["schemas"]["SoloAttemptBrief"] | null); "practice": boolean };
  "SoloAnalysisStudentView": { "enrollment_id": string; "display_name": string; "kind": "registered" | "guest" | "expired_guest" | "deleted"; "guest_number": (number | null); "confirmed_scenarios": number; "current_position": string; "reason_summary": string; "relevant_conditions": Array<string>; "final_status": ("confirmed" | "unconfirmed" | null); "marks": Array<"danger_tendency" | "malicious_off_topic">; "mark_message_ids": Array<string>; "final_summary": (requestComponents["schemas"]["FinalSummaryView"] | null) };
  "SoloAnalysisSummaryView": { "enrolled": number; "started": number; "done": number; "in_progress": number };
  "SoloAnswerEvidenceView": { "message_id": string; "scenario_index": number; "prompt_id": (string | null); "prompt_move": (string | null); "judged": boolean; "behaviors": Array<"off_topic" | "built_on_tutor" | "gave_reason" | "asked_question" | "used_example" | "considered_counterpoint" | "self_corrected">; "stage": (0 | 1 | 2 | 3 | null); "position_shifted": boolean };
  "SoloAttemptBrief": { "id": string; "state": "answering" | "awaiting_tutor" | "tutor_unavailable" | "in_dialogue" | "confirming" | "between_scenarios" | "reviewing" | "awaiting_reflection_prompt" | "reflecting" | "budget_exhausted" | "completed" | "talking_after_summary" | "awaiting_after_summary" | "after_summary_unavailable"; "scenario_index": number; "progress": Array<requestComponents["schemas"]["SoloScenarioProgressView"]>; "review_status": "not_started" | "in_progress" | "completed"; "current_turn": number };
  "SoloAttemptExportView": { "filename": string; "markdown": string };
  "SoloAttemptView": { "id": string; "activity_id": string; "activity_title": string; "course_id": string; "course_name": string; "display_name": string; "state": "answering" | "awaiting_tutor" | "tutor_unavailable" | "in_dialogue" | "confirming" | "between_scenarios" | "reviewing" | "awaiting_reflection_prompt" | "reflecting" | "budget_exhausted" | "completed" | "talking_after_summary" | "awaiting_after_summary" | "after_summary_unavailable"; "scenario_index": number; "scenarios": Array<requestComponents["schemas"]["SoloScenarioView"]>; "messages": Array<requestComponents["schemas"]["SoloMessageView"]>; "candidate_summary": (requestComponents["schemas"]["PersonalSummaryView"] | null); "summary_digest": (string | null); "principle_hint": ("後果主義" | "義務論" | "混合" | null); "revising": boolean; "rejected_summary": (requestComponents["schemas"]["PersonalSummaryView"] | null); "notice": ("tutor_unavailable" | "owner_provider_missing" | null); "final_summary": (requestComponents["schemas"]["FinalSummaryView"] | null); "final_digest": (string | null); "final_status": ("confirmed" | "unconfirmed" | null); "final_revised": boolean; "next_scenario_failed": boolean; "writing_next_scenario": boolean; "after_summary_capped": boolean; "available_actions": Array<"send_message" | "retry" | "confirm_viewpoint" | "revise_viewpoint" | "next_scenario" | "submit_review" | "retry_reflection_prompt" | "continue_reflection" | "submit_reflection" | "continue_without_tutor" | "talk_more" | "refresh_summary" | "talk_after_summary">; "voice_available": boolean };
  "SoloCourseRosterView": { "course_id": string; "course_name": string; "generated_at": number; "counted_activities": number; "summary": requestComponents["schemas"]["SoloRosterSummaryView"]; "students": Array<requestComponents["schemas"]["SoloRosterStudentView"]> };
  "SoloDiscussionView": { "scenario_index": number; "coverage": requestComponents["schemas"]["SoloMetricView"]; "limited_responses": requestComponents["schemas"]["SoloMetricView"]; "needs_support": (boolean | null); "comparison": (requestComponents["schemas"]["SoloReasonComparisonView"] | null) };
  "SoloMessageView": { "id": string; "scenario_index": number; "role": "student" | "tutor"; "text": string; "created_at": number; "move": ("probe" | "clarify" | "challenge" | "reflect" | "summarize" | "hypothetical" | null); "revise_hint": ("stance" | "reason" | "condition" | "changed_mind" | null); "final_feedback": boolean; "after_summary": boolean; "locale": (string | null) };
  "SoloMetricView": { "value": (number | null); "numerator": number; "denominator": number; "unavailable_reason": ("no_data" | "no_opportunity" | "missing_context" | null); "message_ids": Array<string> };
  "SoloMetricsView": { "engagement": requestComponents["schemas"]["SoloMetricView"]; "distraction": requestComponents["schemas"]["SoloMetricView"]; "depth": requestComponents["schemas"]["SoloMetricView"]; "initiative": requestComponents["schemas"]["SoloMetricView"]; "reflection": requestComponents["schemas"]["SoloMetricView"]; "position_shifts": number; "judged_messages": number; "coverage"?: (requestComponents["schemas"]["SoloMetricView"] | null); "recent_distraction"?: (requestComponents["schemas"]["SoloMetricView"] | null); "elaboration"?: (requestComponents["schemas"]["SoloMetricView"] | null); "low_effort"?: (requestComponents["schemas"]["SoloMetricView"] | null); "discussion"?: (requestComponents["schemas"]["SoloDiscussionView"] | null); "current_off_topic_streak"?: (number | null); "longest_off_topic_streak"?: (number | null); "recovery"?: (requestComponents["schemas"]["SoloMetricView"] | null); "evidence"?: Array<requestComponents["schemas"]["SoloAnswerEvidenceView"]> };
  "SoloProgressCellView": { "status": "answering" | "in_dialogue" | "confirming" | "confirmed" | "capped"; "turns": (number | null) };
  "SoloProgressSummaryView": { "enrolled": number; "started": number; "done": number; "attention": number };
  "SoloReasonComparisonView": { "kind": "position_shift" | "adjacent_reasons"; "message_ids": Array<string>; "shift_message_id": (string | null); "context_message_ids": Array<string> };
  "SoloRosterStudentView": { "enrollment_id": string; "display_name": string; "kind": "registered" | "guest" | "expired_guest" | "deleted"; "guest_number": (number | null); "email": (string | null); "joined_at": number; "last_activity_at": (number | null); "completed_activities": number };
  "SoloRosterSummaryView": { "total": number; "registered": number; "guests": number; "expired_guests": number; "deleted": number };
  "SoloScenarioChangeView": { "condition": string; "before": string; "after": string };
  "SoloScenarioProgressView": { "index": number; "status": "in_dialogue" | "confirmed" | "capped" };
  "SoloScenarioView": { "index": number; "id": string; "text": string; "change": (requestComponents["schemas"]["SoloScenarioChangeView"] | null); "answer": (string | null); "status": "in_progress" | "goal_met" | "capped"; "confirmed_summary": (requestComponents["schemas"]["PersonalSummaryView"] | null); "capped_summary"?: (requestComponents["schemas"]["PersonalSummaryView"] | null); "lead"?: (string | null); "original_text"?: (string | null); "translation_origin"?: ("ai" | "teacher" | "bank" | "untranslated" | null); "text_lang"?: (string | null); "original_lang"?: (string | null) };
  "SoloSearchBody": { "kind"?: "free" | "news" | "experts" | "opposing" | "terms"; "query"?: string; "after"?: (string | null) };
  "SoloSearchDigestView": { "lead": string; "points": Array<requestComponents["schemas"]["SoloSearchPointView"]>; "think": string };
  "SoloSearchExpertView": { "name": string; "identity": string; "view": string; "url": string; "outlet": string; "title": string };
  "SoloSearchList": { "limit": number; "used": number; "available": boolean; "ended": boolean; "items": Array<requestComponents["schemas"]["SoloSearchView"]> };
  "SoloSearchMaterialView": { "material_id": string; "title": string; "excerpt": string };
  "SoloSearchPageView": { "url": string; "title": string; "outlet": string; "display": "embed" | "youtube" | "reader" | "none"; "frame_url": (string | null); "video_id": (string | null); "paragraphs": Array<string> };
  "SoloSearchPointView": { "label": string; "text": string };
  "SoloSearchSourceView": { "url": string; "title": string; "outlet": string; "excerpt": string; "translated_from": (string | null) };
  "SoloSearchTermView": { "term": string; "meaning": string; "url": string };
  "SoloSearchView": { "id": string; "kind": "free" | "news" | "experts" | "opposing" | "terms"; "query": string; "search_terms": string; "outcome": "results" | "empty" | "declined" | "off_topic"; "counted": boolean; "summary": string; "digest": (requestComponents["schemas"]["SoloSearchDigestView"] | null); "sources": Array<requestComponents["schemas"]["SoloSearchSourceView"]>; "material": (requestComponents["schemas"]["SoloSearchMaterialView"] | null); "suggestions": Array<string>; "experts": Array<requestComponents["schemas"]["SoloSearchExpertView"]>; "glossary": Array<requestComponents["schemas"]["SoloSearchTermView"]>; "created_at": number };
  "SoloStudentProgressView": { "enrollment_id": string; "display_name": string; "kind": "registered" | "guest" | "expired_guest" | "deleted"; "guest_number": (number | null); "overall": "not_started" | "in_progress" | "done"; "cells": Array<requestComponents["schemas"]["SoloProgressCellView"]>; "review_status": "not_started" | "in_progress" | "completed"; "final_status": ("confirmed" | "unconfirmed" | null); "last_activity_at": (number | null); "attention": boolean; "metrics": (requestComponents["schemas"]["SoloMetricsView"] | null); "marks": Array<"danger_tendency" | "malicious_off_topic">; "mark_message_ids": Array<string> };
  "Stance": { "id": string; "label": string; "description": string };
  "StanceOptionView": { "option_id": string; "text": string; "count": number; "percent": number };
  "Start": { "action_id": string; "expected_roster_digest": string; "accept_temporary_aliases"?: boolean };
  "SystemAIInput": { "adapter": string; "model": string; "api_key"?: (string | null); "base_url"?: (string | null); "effort"?: ("low" | "medium" | "high" | null) };
  "SystemAIModelsInput": { "adapter": string; "api_key"?: (string | null); "base_url"?: (string | null) };
  "SystemAIModelsView": { "models": Array<requestComponents["schemas"]["ModelOption"]> };
  "SystemAITestView": { "ok"?: true };
  "SystemAIView": { "configured": boolean; "adapter": (string | null); "model": (string | null); "base_url": (string | null); "key_last4": (string | null); "effort": ("low" | "medium" | "high" | null); "effort_adjustable": boolean; "updated_at": (number | null); "updated_by": ((requestComponents["schemas"]["AdminAuthor"] | requestComponents["schemas"]["DeployAuthor"]) | null); "fallback_enabled": boolean };
  "TeacherActivityView": { "id": string; "title": string; "course_id": string; "course_name": string; "original_title"?: (string | null); "original_course_name"?: (string | null); "status": "draft" | "scheduled" | "open" | "ended" };
  "TeacherAttemptView": { "id": string; "state": "answering" | "awaiting_tutor" | "tutor_unavailable" | "in_dialogue" | "confirming" | "between_scenarios" | "reviewing" | "awaiting_reflection_prompt" | "reflecting" | "budget_exhausted" | "completed" | "talking_after_summary" | "awaiting_after_summary" | "after_summary_unavailable"; "scenario_index": number; "scenarios": Array<requestComponents["schemas"]["TeacherScenarioView"]>; "messages": Array<requestComponents["schemas"]["SoloMessageView"]>; "candidate_summary": (requestComponents["schemas"]["PersonalSummaryView"] | null); "revising": boolean; "final_summary": (requestComponents["schemas"]["FinalSummaryView"] | null); "final_status": ("confirmed" | "unconfirmed" | null); "final_revised": boolean; "review_status": "not_started" | "in_progress" | "completed"; "cells": Array<requestComponents["schemas"]["SoloProgressCellView"]> };
  "TeacherBankItemInput": { "title": string; "scenario": string };
  "TeacherBankItemList": { "items": Array<requestComponents["schemas"]["TeacherBankItemView"]> };
  "TeacherBankItemView": { "id": string; "title": string; "scenario": string; "translated_title"?: (string | null); "translated_scenario"?: (string | null); "translation_origin"?: ("ai" | "teacher" | "bank" | null); "text_lang"?: (string | null); "original_lang"?: (string | null) };
  "TeacherBankSaveResult": { "item": requestComponents["schemas"]["TeacherBankItemView"]; "created": boolean };
  "TeacherMarkedMessageView": { "message_id": string; "marks": Array<"danger_tendency" | "malicious_off_topic"> };
  "TeacherScenarioView": { "index": number; "id": string; "text": string; "change": (requestComponents["schemas"]["SoloScenarioChangeView"] | null); "answer": (string | null); "status": "in_progress" | "goal_met" | "capped"; "confirmed_summary": (requestComponents["schemas"]["PersonalSummaryView"] | null); "rejected_at": Array<number>; "first_message_id": (string | null); "lead"?: (string | null); "original_text"?: (string | null); "translation_origin"?: ("ai" | "teacher" | "bank" | "untranslated" | null); "text_lang"?: (string | null); "original_lang"?: (string | null); "stances": Array<requestComponents["schemas"]["TeacherStanceView"]>; "marked_messages": Array<requestComponents["schemas"]["TeacherMarkedMessageView"]> };
  "TeacherStanceView": { "stance_id": string; "label": string; "confidence": "low" | "medium" | "high"; "message_id": string; "at": number };
  "TeacherStudentView": { "enrollment_id": string; "display_name": string; "kind": "registered" | "guest" | "expired_guest" | "deleted"; "guest_number": (number | null); "last_activity_at": (number | null) };
  "TeacherTranscriptView": { "activity": requestComponents["schemas"]["TeacherActivityView"]; "student": requestComponents["schemas"]["TeacherStudentView"]; "attempt": (requestComponents["schemas"]["TeacherAttemptView"] | null); "translations"?: Record<string, requestComponents["schemas"]["TranscriptTranslationItem"]>; "translation"?: (requestComponents["schemas"]["TranscriptTranslationState"] | null) };
  "ToggleUpdate": { "enabled": boolean };
  "ToggleView": { "key": string; "name": string; "description": string; "enabled": boolean; "updated_at": (number | null); "updated_by_name": (string | null); "disable_warning": (string | null); "enable_blocked": ("SYSTEM_AI_NOT_CONFIGURED" | "VOICE_AI_NOT_CONFIGURED" | null) };
  "TokenRequest": { "token": string };
  "TranscriptTranslate": { "force"?: boolean; "retry"?: boolean; "scope"?: "transcript" | "analysis" };
  "TranscriptTranslationItem": { "status": "pending" | "ready" | "failed"; "parts": Record<string, string> };
  "TranscriptTranslationState": { "locale": string; "enabled": boolean; "connected": boolean; "available": boolean; "untranslated_count": number; "failed_count": number };
  "TranscriptTranslationView": { "translations": Record<string, requestComponents["schemas"]["TranscriptTranslationItem"]>; "translation": requestComponents["schemas"]["TranscriptTranslationState"]; "remaining_batches": number };
  "TranslationEdit": { "field": "title" | "scenario" | "name" | "intro"; "text": string; "source_hash": string; "replaces"?: (string | null) };
  "TranslationFieldView": { "field": "title" | "scenario" | "name" | "intro"; "status": "missing" | "stale" | "pending" | "ready" | "failed" | "same"; "origin": ("ai" | "teacher" | "bank" | null); "text": string; "source_hash": string; "previous_text": (string | null); "previous_by_teacher": boolean; "over_limit": boolean; "max_length": number; "editable": boolean };
  "TranslationGenerate": { "force"?: boolean; "missing_only"?: boolean };
  "TranslationLocaleView": { "locale": "zh-Hant" | "zh-Hans" | "en" | "es"; "fields": Array<requestComponents["schemas"]["TranslationFieldView"]>; "available_actions": Array<"generate" | "regenerate" | "edit"> };
  "TranslationSave": { "fields": Array<requestComponents["schemas"]["TranslationEdit"]> };
  "TranslationsView": { "enabled": boolean; "connected": boolean; "locales": Array<requestComponents["schemas"]["TranslationLocaleView"]>; "not_rewritten"?: Array<"title" | "scenario" | "name" | "intro"> };
  "TrialRecord": { "title": string; "scenario": string; "count": number; "last_at": number; "latest_trial_id": string };
  "TrialStart": { "topic_id"?: (string | null); "bank_item_id"?: (string | null); "title"?: (string | null); "scenario"?: (string | null); "restart_of"?: (string | null); "material_ids"?: Array<string> };
  "TrialStarted": { "trial_id": string; "resumed"?: boolean; "materials_expired"?: boolean };
  "TrialView": { "title": string; "attempt": requestComponents["schemas"]["SoloAttemptView"] };
  "UpdateProfile": { "name"?: (string | null); "base_url"?: (string | null); "organization"?: (string | null); "project"?: (string | null); "default_model"?: (string | null); "enabled"?: (boolean | null) };
  "ValidationError": { "loc": Array<(string | number)>; "msg": string; "type": string; "input"?: unknown; "ctx"?: Record<string, unknown> };
  "VerificationDelivery": { "mail_id": string; "delivery_state": string; "expires_at": number };
  "VerificationMailRequest": { "email": string; "next"?: (string | null) };
  "VerificationMailView": { "status": "REQUEST_RECORDED" | "ALREADY_VERIFIED"; "message": string; "delivery"?: (requestComponents["schemas"]["VerificationDelivery"] | null) };
  "VerificationStatusDelivery": { "state": string; "provider"?: (string | null); "provider_message_id"?: (string | null); "provider_status"?: (string | null); "attempts"?: (number | null); "created_at"?: (number | null); "updated_at"?: (number | null); "sent_at"?: (number | null); "delivered_at"?: (number | null); "last_error"?: (string | null); "preview_url"?: (string | null) };
  "VerificationStatusView": { "verified": boolean; "email_masked": string; "authority_state": "EMAIL_VERIFICATION" | "FULL_PRODUCT"; "delivery": requestComponents["schemas"]["VerificationStatusDelivery"] };
  "VerifiedView": { "status": "VERIFIED" };
  "Viewport": { "w": number; "h": number };
  "VoiceAIInput": { "adapter": string; "model": string; "voice_name": string; "api_key"?: (string | null) };
  "VoiceAIModelsInput": { "adapter": string; "api_key"?: (string | null) };
  "VoiceAIView": { "configured": boolean; "adapter": (string | null); "model": (string | null); "voice_name": (string | null); "key_last4": (string | null); "updated_at": (number | null); "updated_by": ((requestComponents["schemas"]["AdminAuthor"] | requestComponents["schemas"]["DeployAuthor"]) | null); "voice_mode_enabled": boolean; "voices": Record<string, Array<string>>; "default_voices": Record<string, string> };
  "VoiceConnectionInput": { "adapter": string; "model": string; "voice_name": string; "api_key"?: (string | null) };
  "VoiceConnectionModeInput": { "mode": "system" | "own" };
  "VoiceConnectionModelsInput": { "adapter": string; "api_key"?: (string | null) };
  "VoiceConnectionModelsView": { "models": Array<requestComponents["schemas"]["ModelOption"]> };
  "VoiceConnectionView": { "mode": "system" | "own"; "configured": boolean; "adapter": (string | null); "model": (string | null); "voice_name": (string | null); "key_last4": (string | null); "key_usable": boolean; "platform_enabled": boolean; "system_available": boolean; "voices": Record<string, Array<string>>; "default_voices": Record<string, string>; "updated_at"?: (number | null) };
  "VoiceReportView": { "days": number; "costed": boolean; "sessions": Array<requestComponents["schemas"]["VoiceSessionView"]>; "totals": requestComponents["schemas"]["VoiceTotalsView"] };
  "VoiceSessionView": { "at": number; "username": (string | null); "endpoint": string; "model": (string | null); "input_tokens": number; "output_tokens": number; "audio_input_tokens": number; "audio_output_tokens": number; "cost": (number | null) };
  "VoiceTotalsView": { "sessions": number; "input_tokens": number; "output_tokens": number; "cost": (number | null) };
} }

export interface paths {
  "/account": {
    "delete": { body: requestComponents["schemas"]["DeleteAccountRequest"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["DeleteAccountView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/account/avatar": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: unknown; responseMedia: "image/jpeg"; path: never; query: never };
    "put": { body: requestComponents["schemas"]["AvatarUpload"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AccountView"]; responseMedia: "application/json"; path: never; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["AccountView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/account/deletion-check": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["DeleteAccountCoursesView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/account/locale": {
    "put": { body: requestComponents["schemas"]["LocaleUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AccountView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/account/password": {
    "put": { body: requestComponents["schemas"]["ChangePasswordRequest"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ChangePasswordView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/account/profile": {
    "patch": { body: requestComponents["schemas"]["ProfileUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AccountView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/activities/{activity_id}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ActivityTeacherView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
    "put": { body: requestComponents["schemas"]["ActivityDraft"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ActivityTeacherView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
    "patch": { body: requestComponents["schemas"]["ActivityDetailsUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ActivityTeacherView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: null; responseMedia: "none"; path: { "activity_id": string }; query: never };
  };
  "/activities/{activity_id}/copy": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ActivityTeacherView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/activities/{activity_id}/expansion": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ActivityTeacherView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
    "put": { body: requestComponents["schemas"]["ActivityExpansion"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ActivityTeacherView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/activities/{activity_id}/guest-join": {
    "post": { body: requestComponents["schemas"]["GuestActivityJoin"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["GuestJoinResult"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/activities/{activity_id}/join": {
    "post": { body: requestComponents["schemas"]["ActivityJoin"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ActivityJoinResult"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/activities/{activity_id}/join-preview": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ActivityJoinPreview"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/activities/{activity_id}/materials": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ActivityMaterialList"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
    "put": { body: requestComponents["schemas"]["ActivityMaterialSelection"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ActivityMaterialList"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/activities/{activity_id}/materials/{material_id}/file": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: unknown; responseMedia: "application/pdf"; path: { "activity_id": string; "material_id": string }; query: never };
  };
  "/activities/{activity_id}/materials/{material_id}/reader": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ActivityMaterialReader"]; responseMedia: "application/json"; path: { "activity_id": string; "material_id": string }; query: never };
  };
  "/activities/{activity_id}/public-preview": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["PublicActivityPreview"]; responseMedia: "application/json"; path: { "activity_id": string }; query: { "locale"?: ("zh-Hant" | "zh-Hans" | "en" | "es" | null) } };
  };
  "/activities/{activity_id}/translations": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["TranslationsView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/activities/{activity_id}/translations/{locale}": {
    "post": { body: (requestComponents["schemas"]["TranslationGenerate"] | null); bodyRequired: false; requestMedia: "application/json"; response: components["schemas"]["TranslationsView"]; responseMedia: "application/json"; path: { "activity_id": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" }; query: never };
    "put": { body: requestComponents["schemas"]["TranslationSave"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["TranslationsView"]; responseMedia: "application/json"; path: { "activity_id": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" }; query: never };
  };
  "/activities/{activity_id}/{action}": {
    "post": { body: (requestComponents["schemas"]["ActivityTransition"] | null); bodyRequired: false; requestMedia: "application/json"; response: components["schemas"]["ActivityTeacherView"]; responseMedia: "application/json"; path: { "activity_id": string; "action": "publish" | "start_now" | "end_now" }; query: never };
  };
  "/admin/admins": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["AdminView"]>; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["AdminCreate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AdminView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/admin/admins/{account_id}": {
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: null; responseMedia: "none"; path: { "account_id": string }; query: never };
  };
  "/admin/announcements": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["AnnouncementView"]>; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["AnnouncementInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AnnouncementView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/admin/announcements/{announcement_id}": {
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: null; responseMedia: "none"; path: { "announcement_id": string }; query: never };
  };
  "/admin/interaction-log": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["InteractionLogView"]; responseMedia: "application/json"; path: never; query: { "days"?: number } };
  };
  "/admin/interaction-log/export": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["InteractionExportView"]; responseMedia: "application/json"; path: never; query: { "days"?: number } };
  };
  "/admin/reports/eval": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["EvalReportView"]; responseMedia: "application/json"; path: never; query: { "days"?: number } };
  };
  "/admin/reports/voice": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["VoiceReportView"]; responseMedia: "application/json"; path: never; query: { "days"?: number } };
  };
  "/admin/system-ai": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SystemAIView"]; responseMedia: "application/json"; path: never; query: never };
    "put": { body: requestComponents["schemas"]["SystemAIInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["SystemAIView"]; responseMedia: "application/json"; path: never; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SystemAIView"]; responseMedia: "application/json"; path: never; query: { "expected_updated_at": number } };
  };
  "/admin/system-ai/models": {
    "post": { body: requestComponents["schemas"]["SystemAIModelsInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["SystemAIModelsView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/admin/system-ai/test": {
    "post": { body: requestComponents["schemas"]["SystemAIInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["SystemAITestView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/admin/toggles": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["ToggleView"]>; responseMedia: "application/json"; path: never; query: never };
  };
  "/admin/toggles/{key}": {
    "put": { body: requestComponents["schemas"]["ToggleUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ToggleView"]; responseMedia: "application/json"; path: { "key": string }; query: never };
  };
  "/admin/voice-ai": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["VoiceAIView"]; responseMedia: "application/json"; path: never; query: never };
    "put": { body: requestComponents["schemas"]["VoiceAIInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["VoiceAIView"]; responseMedia: "application/json"; path: never; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["VoiceAIView"]; responseMedia: "application/json"; path: never; query: { "expected_updated_at": number } };
  };
  "/admin/voice-ai/models": {
    "post": { body: requestComponents["schemas"]["VoiceAIModelsInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["SystemAIModelsView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/admin/voice-ai/test": {
    "post": { body: requestComponents["schemas"]["VoiceAIInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["SystemAITestView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/ai-settings/account": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["AISettingsView"]; responseMedia: "application/json"; path: never; query: never };
    "put": { body: requestComponents["schemas"]["SettingsUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AISettingsView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/ai-settings/connection": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["AIConnectionView"]; responseMedia: "application/json"; path: never; query: never };
    "put": { body: requestComponents["schemas"]["AIConnectionInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AIConnectionView"]; responseMedia: "application/json"; path: never; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["AIConnectionView"]; responseMedia: "application/json"; path: never; query: { "expected_updated_at": number } };
  };
  "/ai-settings/connection/mode": {
    "put": { body: requestComponents["schemas"]["AIConnectionModeInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AIConnectionView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/ai-settings/connection/models": {
    "post": { body: requestComponents["schemas"]["AIConnectionModelsInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AIConnectionModelsView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/ai-settings/connection/test": {
    "post": { body: requestComponents["schemas"]["AIConnectionInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AIConnectionTestView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/ai-settings/connection/usage": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["AIConnectionUsageView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/ai-settings/connection/voice": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["VoiceConnectionView"]; responseMedia: "application/json"; path: never; query: never };
    "put": { body: requestComponents["schemas"]["VoiceConnectionInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["VoiceConnectionView"]; responseMedia: "application/json"; path: never; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["VoiceConnectionView"]; responseMedia: "application/json"; path: never; query: { "expected_updated_at": number } };
  };
  "/ai-settings/connection/voice/mode": {
    "put": { body: requestComponents["schemas"]["VoiceConnectionModeInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["VoiceConnectionView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/ai-settings/connection/voice/models": {
    "post": { body: requestComponents["schemas"]["VoiceConnectionModelsInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["VoiceConnectionModelsView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/ai-settings/connection/voice/test": {
    "post": { body: requestComponents["schemas"]["VoiceConnectionInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AIConnectionTestView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/forgot-password": {
    "post": { body: requestComponents["schemas"]["MailRequest"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["MailRequestView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/guest": {
    "post": { body: requestComponents["schemas"]["GuestJoin"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AccountView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/guest/upgrade": {
    "post": { body: requestComponents["schemas"]["GuestUpgrade"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AccountView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/login": {
    "post": { body: requestComponents["schemas"]["Login"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["LoginView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/logout": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SignedOutView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/me": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["AccountView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/register": {
    "post": { body: requestComponents["schemas"]["Register"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AccountView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/reset-password": {
    "post": { body: requestComponents["schemas"]["ResetRequest"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["PasswordResetView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/verification-email": {
    "post": { body: requestComponents["schemas"]["VerificationMailRequest"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["VerificationMailView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/verification-status": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["VerificationStatusView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/auth/verify": {
    "post": { body: requestComponents["schemas"]["TokenRequest"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["VerifiedView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/bank/questions": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["BankSearchResult"]; responseMedia: "application/json"; path: never; query: { "q"?: string; "offset"?: number; "limit"?: number; "mine"?: boolean } };
    "post": { body: requestComponents["schemas"]["Publish"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["BankQuestionDetail"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/bank/questions/{bank_id}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["BankQuestionDetail"]; responseMedia: "application/json"; path: { "bank_id": string }; query: never };
  };
  "/bank/questions/{bank_id}/import": {
    "post": { body: requestComponents["schemas"]["ImportQuestion"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["BankImportResult"]; responseMedia: "application/json"; path: { "bank_id": string }; query: never };
  };
  "/bank/questions/{bank_id}/unpublish": {
    "post": { body: requestComponents["schemas"]["BankMutation"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["BankUnpublishResult"]; responseMedia: "application/json"; path: { "bank_id": string }; query: never };
  };
  "/classrooms": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["RoomSummary"]>; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["CreateRoom"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["RoomView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/classrooms/join": {
    "post": { body: requestComponents["schemas"]["JoinRoom"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["RoomView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/classrooms/{room_id}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["RoomView"]; responseMedia: "application/json"; path: { "room_id": string }; query: { "mode"?: string } };
  };
  "/classrooms/{room_id}/budget": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["RoomBudgetView"]; responseMedia: "application/json"; path: { "room_id": string }; query: { "live_llm_call_budget": number } };
  };
  "/classrooms/{room_id}/commands": {
    "post": { body: requestComponents["schemas"]["Command"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ClassroomActionReceipt"]; responseMedia: "application/json"; path: { "room_id": string }; query: never };
  };
  "/classrooms/{room_id}/events": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ClassroomEventPage"]; responseMedia: "application/json"; path: { "room_id": string }; query: { "after"?: number } };
  };
  "/classrooms/{room_id}/reactions": {
    "post": { body: requestComponents["schemas"]["Reaction"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ClassroomActionReceipt"]; responseMedia: "application/json"; path: { "room_id": string }; query: never };
  };
  "/course-join/guest": {
    "post": { body: requestComponents["schemas"]["GuestCourseJoin"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["GuestJoinResult"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/course-join/preview": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["JoinPreview"]; responseMedia: "application/json"; path: never; query: { "code": string } };
  };
  "/course-join/public-preview": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["PublicJoinPreview"]; responseMedia: "application/json"; path: never; query: { "code": string; "locale"?: ("zh-Hant" | "zh-Hans" | "en" | "es" | null) } };
  };
  "/courses": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["CourseLists"]; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["CourseCreate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["CourseTeacherView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/courses/join": {
    "post": { body: requestComponents["schemas"]["CourseJoin"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["CourseStudentView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/courses/{course_id}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: (components["schemas"]["CourseTeacherView"] | components["schemas"]["CourseStudentView"]); responseMedia: "application/json"; path: { "course_id": string }; query: { "role"?: ("teacher" | "student" | null) } };
    "patch": { body: requestComponents["schemas"]["CourseUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["CourseTeacherView"]; responseMedia: "application/json"; path: { "course_id": string }; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: null; responseMedia: "none"; path: { "course_id": string }; query: never };
  };
  "/courses/{course_id}/activities": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: (components["schemas"]["ActivityTeacherList"] | components["schemas"]["ActivityStudentList"]); responseMedia: "application/json"; path: { "course_id": string }; query: { "role"?: ("teacher" | "student" | null) } };
    "post": { body: requestComponents["schemas"]["ActivityDraft"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ActivityTeacherView"]; responseMedia: "application/json"; path: { "course_id": string }; query: never };
  };
  "/courses/{course_id}/activity-drafts/generate": {
    "post": { body: requestComponents["schemas"]["ActivityDraftMaterials"]; bodyRequired: true; requestMedia: "multipart/form-data"; response: components["schemas"]["ActivityDraftGenerated"]; responseMedia: "application/json"; path: { "course_id": string }; query: never };
  };
  "/courses/{course_id}/activity-materials/link": {
    "post": { body: requestComponents["schemas"]["ActivityMaterialLink"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ActivityMaterialView"]; responseMedia: "application/json"; path: { "course_id": string }; query: never };
  };
  "/courses/{course_id}/activity-materials/upload": {
    "post": { body: requestComponents["schemas"]["ActivityMaterialUpload"]; bodyRequired: true; requestMedia: "multipart/form-data"; response: components["schemas"]["ActivityMaterialView"]; responseMedia: "application/json"; path: { "course_id": string }; query: never };
  };
  "/courses/{course_id}/students/{enrollment_id}": {
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: null; responseMedia: "none"; path: { "course_id": string; "enrollment_id": string }; query: never };
  };
  "/courses/{course_id}/translations": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["TranslationsView"]; responseMedia: "application/json"; path: { "course_id": string }; query: never };
  };
  "/courses/{course_id}/translations/{locale}": {
    "post": { body: (requestComponents["schemas"]["TranslationGenerate"] | null); bodyRequired: false; requestMedia: "application/json"; response: components["schemas"]["TranslationsView"]; responseMedia: "application/json"; path: { "course_id": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" }; query: never };
    "put": { body: requestComponents["schemas"]["TranslationSave"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["TranslationsView"]; responseMedia: "application/json"; path: { "course_id": string; "locale": "zh-Hant" | "zh-Hans" | "en" | "es" }; query: never };
  };
  "/courses/{course_id}/{action}": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["CourseTeacherView"]; responseMedia: "application/json"; path: { "course_id": string; "action": "rotate_code" | "disable_code" | "enable_code" }; query: never };
  };
  "/feedback": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["FeedbackPage"]; responseMedia: "application/json"; path: never; query: { "page"?: number } };
    "post": { body: requestComponents["schemas"]["FeedbackCreate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["FeedbackCreated"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/feedback/{feedback_id}/screenshot": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["FeedbackScreenshot"]; responseMedia: "application/json"; path: { "feedback_id": string }; query: never };
  };
  "/groups/classrooms/{rid}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: (components["schemas"]["GroupCollectionView"] | components["schemas"]["GroupRunView"] | components["schemas"]["LegacyGroupView"]); responseMedia: "application/json"; path: { "rid": string }; query: never };
  };
  "/groups/classrooms/{rid}/ai-students": {
    "post": { body: requestComponents["schemas"]["AddAIStudents"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AddAIStudentsReceipt"]; responseMedia: "application/json"; path: { "rid": string }; query: never };
  };
  "/groups/classrooms/{rid}/ai-students/clear": {
    "post": { body: requestComponents["schemas"]["ClearAIStudents"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ClearAIStudentsReceipt"]; responseMedia: "application/json"; path: { "rid": string }; query: never };
  };
  "/groups/classrooms/{rid}/analysis": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["GroupAnalysisView"]; responseMedia: "application/json"; path: { "rid": string }; query: never };
  };
  "/groups/classrooms/{rid}/configure": {
    "post": { body: requestComponents["schemas"]["Configure"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["GroupActionReceipt"]; responseMedia: "application/json"; path: { "rid": string }; query: never };
  };
  "/groups/classrooms/{rid}/questions/{index}/radar": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["RadarView"]; responseMedia: "application/json"; path: { "rid": string; "index": number }; query: never };
  };
  "/groups/classrooms/{rid}/start": {
    "post": { body: requestComponents["schemas"]["Start"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["GroupStartReceipt"]; responseMedia: "application/json"; path: { "rid": string }; query: never };
  };
  "/groups/runs/{rid}/commands": {
    "post": { body: requestComponents["schemas"]["GroupCommand"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["GroupActionReceipt"]; responseMedia: "application/json"; path: { "rid": string }; query: never };
  };
  "/groups/runs/{rid}/members/{mid}/identity": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["GroupMemberIdentityView"]; responseMedia: "application/json"; path: { "rid": string; "mid": string }; query: never };
  };
  "/library/classrooms": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["LibraryClassroomView"]>; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["CreateClassroom"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["LibraryClassroomView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/library/classrooms/{cid}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["LibraryClassroomDetailView"]; responseMedia: "application/json"; path: { "cid": string }; query: never };
  };
  "/library/classrooms/{cid}/ai-settings": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ClassroomAISettingsView"]; responseMedia: "application/json"; path: { "cid": string }; query: never };
    "put": { body: requestComponents["schemas"]["SettingsUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ClassroomAISettingsView"]; responseMedia: "application/json"; path: { "cid": string }; query: never };
  };
  "/library/classrooms/{cid}/batches": {
    "post": { body: requestComponents["schemas"]["CreateBatch"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ClassroomBatchView"]; responseMedia: "application/json"; path: { "cid": string }; query: never };
  };
  "/library/classrooms/{cid}/scripts": {
    "post": { body: requestComponents["schemas"]["AttachScript"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AttachedScriptView"]; responseMedia: "application/json"; path: { "cid": string }; query: never };
  };
  "/meta/revision": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["RevisionView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/notifications": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<(components["schemas"]["AnnouncementNotice"] | components["schemas"]["GuestExpiryNotice"] | components["schemas"]["ActivityNotice"])>; responseMedia: "application/json"; path: never; query: never };
  };
  "/notifications/read": {
    "post": { body: requestComponents["schemas"]["NotificationReadInput"]; bodyRequired: true; requestMedia: "application/json"; response: null; responseMedia: "none"; path: never; query: never };
  };
  "/provider-profiles": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["ProfileView"]>; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["CreateProfile"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ProfileView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/provider-profiles/{profile_id}": {
    "patch": { body: requestComponents["schemas"]["UpdateProfile"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ProfileView"]; responseMedia: "application/json"; path: { "profile_id": string }; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ProfileDeletedView"]; responseMedia: "application/json"; path: { "profile_id": string }; query: never };
  };
  "/provider-profiles/{profile_id}/credential": {
    "post": { body: requestComponents["schemas"]["CredentialUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ProfileView"]; responseMedia: "application/json"; path: { "profile_id": string }; query: never };
  };
  "/provider-profiles/{profile_id}/models": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ModelDiscoveryView"]; responseMedia: "application/json"; path: { "profile_id": string }; query: never };
  };
  "/provider-profiles/{profile_id}/test": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ConnectionTestView"]; responseMedia: "application/json"; path: { "profile_id": string }; query: never };
  };
  "/public-config": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["PublicConfigView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/readiness": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ReadinessView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/scripts": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["ScriptView"]>; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["ScriptSave"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ScriptView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/scripts/assist": {
    "post": { body: requestComponents["schemas"]["ScriptAssistRequest"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ScriptAssistView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/scripts/import": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ScriptView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/scripts/samples": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SampleQuestionSet"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/scripts/{script_id}": {
    "put": { body: requestComponents["schemas"]["ScriptSave"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["ScriptView"]; responseMedia: "application/json"; path: { "script_id": string }; query: never };
  };
  "/scripts/{script_id}/adopt-question/{room_id}/{index}": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ScriptRevisionView"]; responseMedia: "application/json"; path: { "script_id": string; "room_id": string; "index": number }; query: never };
  };
  "/scripts/{script_id}/yaml": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: string; responseMedia: "application/yaml"; path: { "script_id": string }; query: never };
  };
  "/solo/activities/{activity_id}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloActivityView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/analysis": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloActivityAnalysisView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/attempt": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloAttemptView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/decision-factors": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["DecisionFactorsView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/decision-factors/translations": {
    "post": { body: requestComponents["schemas"]["AnalysisTranslate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["AnalysisTranslationView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/progress": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloActivityProgressView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/radar": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["RadarView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/radar/dimensions/{index}": {
    "patch": { body: requestComponents["schemas"]["RadarDimensionUpdate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["RadarView"]; responseMedia: "application/json"; path: { "activity_id": string; "index": number }; query: never };
  };
  "/solo/activities/{activity_id}/scenario-translation": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ScenarioTranslationView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/searches": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloSearchList"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
    "post": { body: requestComponents["schemas"]["SoloSearchBody"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["SoloSearchView"]; responseMedia: "application/json"; path: { "activity_id": string }; query: never };
  };
  "/solo/activities/{activity_id}/searches/{search_id}/{listed}/{position}/page": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloSearchPageView"]; responseMedia: "application/json"; path: { "activity_id": string; "search_id": string; "listed": "experts" | "sources"; "position": number }; query: never };
  };
  "/solo/activities/{activity_id}/students/{enrollment_id}/attempt": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["TeacherTranscriptView"]; responseMedia: "application/json"; path: { "activity_id": string; "enrollment_id": string }; query: { "after"?: (string | null); "scope"?: "transcript" | "analysis" } };
  };
  "/solo/activities/{activity_id}/students/{enrollment_id}/attempt/translations": {
    "post": { body: requestComponents["schemas"]["TranscriptTranslate"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["TranscriptTranslationView"]; responseMedia: "application/json"; path: { "activity_id": string; "enrollment_id": string }; query: never };
  };
  "/solo/attempts/{attempt_id}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloAttemptView"]; responseMedia: "application/json"; path: { "attempt_id": string }; query: never };
  };
  "/solo/attempts/{attempt_id}/export": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloAttemptExportView"]; responseMedia: "application/json"; path: { "attempt_id": string }; query: { "utc_offset"?: (number | null) } };
  };
  "/solo/attempts/{attempt_id}/{action}": {
    "post": { body: (requestComponents["schemas"]["SendMessageBody"] | requestComponents["schemas"]["ConfirmViewpointBody"] | null); bodyRequired: false; requestMedia: "application/json"; response: components["schemas"]["SoloAttemptView"]; responseMedia: "application/json"; path: { "attempt_id": string; "action": "send_message" | "retry" | "confirm_viewpoint" | "revise_viewpoint" | "next_scenario" | "submit_review" | "retry_reflection_prompt" | "continue_reflection" | "submit_reflection" | "continue_without_tutor" | "talk_more" | "refresh_summary" | "talk_after_summary" }; query: never };
  };
  "/solo/courses/{course_id}/students": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["SoloCourseRosterView"]; responseMedia: "application/json"; path: { "course_id": string }; query: never };
  };
  "/solo/practice": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["PracticeList"]; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["PracticeStart"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["PracticeStarted"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/solo/practice/bank": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["PracticeTopic"]>; responseMedia: "application/json"; path: never; query: never };
  };
  "/solo/practice/{attempt_id}": {
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: null; responseMedia: "none"; path: { "attempt_id": string }; query: never };
  };
  "/solo/trials": {
    "post": { body: requestComponents["schemas"]["TrialStart"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["TrialStarted"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/solo/trials/records": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: Array<components["schemas"]["TrialRecord"]>; responseMedia: "application/json"; path: never; query: never };
  };
  "/solo/trials/{trial_id}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["TrialView"]; responseMedia: "application/json"; path: { "trial_id": string }; query: { "record"?: boolean } };
  };
  "/suggestions/other": {
    "post": { body: requestComponents["schemas"]["OtherSuggestionRequest"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["OtherSuggestionView"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/teacher-bank/drafts/generate": {
    "post": { body: requestComponents["schemas"]["ActivityDraftMaterials"]; bodyRequired: true; requestMedia: "multipart/form-data"; response: components["schemas"]["ActivityDraftGenerated"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/teacher-bank/items": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["TeacherBankItemList"]; responseMedia: "application/json"; path: never; query: never };
    "post": { body: requestComponents["schemas"]["TeacherBankItemInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["TeacherBankSaveResult"]; responseMedia: "application/json"; path: never; query: never };
  };
  "/teacher-bank/items/{item_id}": {
    "get": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["TeacherBankItemView"]; responseMedia: "application/json"; path: { "item_id": string }; query: never };
    "patch": { body: requestComponents["schemas"]["TeacherBankItemInput"]; bodyRequired: true; requestMedia: "application/json"; response: components["schemas"]["TeacherBankItemView"]; responseMedia: "application/json"; path: { "item_id": string }; query: never };
    "delete": { body: never; bodyRequired: false; requestMedia: "none"; response: null; responseMedia: "none"; path: { "item_id": string }; query: never };
  };
  "/webhooks/resend": {
    "post": { body: never; bodyRequired: false; requestMedia: "none"; response: components["schemas"]["ResendWebhookView"]; responseMedia: "application/json"; path: never; query: never };
  };
}

// Generated from backend/app/modules/contract/contracts.py.
export type ClassroomReasonCode = "ACCOUNT_DATA_TAKEN" | "ACCOUNT_DELETE_UNAVAILABLE" | "ACCOUNT_HAS_COURSES" | "ACCOUNT_PENDING_VERIFICATION" | "ACCOUNT_ROLE_FORBIDDEN" | "ACCOUNT_USERNAME_MISMATCH" | "ACTION_ID_PAYLOAD_CONFLICT" | "ACTION_SCOPE_REQUIRED" | "ACTIVITY_ACTION_UNAVAILABLE" | "ACTIVITY_DRAFT_CHANGED" | "ACTIVITY_ENDED" | "ACTIVITY_LOCKED" | "ACTIVITY_NOT_FOUND" | "ACTIVITY_NOT_OPEN" | "ACTIVITY_TIME_INVALID" | "ADMIN_ACCOUNT_NOT_FOUND" | "ADMIN_ALREADY" | "ADMIN_CANNOT_REMOVE_SELF" | "ADMIN_GUEST_NOT_ALLOWED" | "ADMIN_NOT_FOUND" | "ADMIN_TOGGLE_NOT_FOUND" | "ADMIN_UNVERIFIED" | "AI_BUDGET_REQUIRED" | "AI_CONNECTION_ADAPTER_INVALID" | "AI_CONNECTION_BASE_URL_INVALID" | "AI_CONNECTION_BASE_URL_NOT_ALLOWED" | "AI_CONNECTION_BASE_URL_REQUIRED" | "AI_CONNECTION_CHANGED" | "AI_CONNECTION_KEY_INVALID" | "AI_CONNECTION_KEY_MALFORMED" | "AI_CONNECTION_KEY_REQUIRED" | "AI_CONNECTION_MODEL_INVALID" | "AI_CONNECTION_MODEL_NOT_FOUND" | "AI_CONNECTION_MODEL_REQUIRED" | "AI_CONNECTION_NAME_INVALID" | "AI_CONNECTION_NAME_TAKEN" | "AI_CONNECTION_NO_KEPT_KEY" | "AI_CONNECTION_QUOTA" | "AI_CONNECTION_SYSTEM_UNAVAILABLE" | "AI_CONNECTION_TIMEOUT" | "AI_CONNECTION_UNREACHABLE" | "AI_CONNECTION_VOICE_CHANGED" | "AI_CONNECTION_VOICE_NO_KEPT_KEY" | "AI_DRAFT_FAILED" | "AI_DRAFT_FILE_TOO_LARGE" | "AI_DRAFT_FILE_TYPE" | "AI_DRAFT_MATERIALS_REQUIRED" | "AI_DRAFT_TIMEOUT" | "AI_DRAFT_TOO_MANY" | "AI_DRAFT_UNAVAILABLE" | "AI_DRAFT_UNREADABLE" | "AI_MODEL_ID_REQUIRED" | "AI_ROLE_REQUIRED" | "ALREADY_SIGNED_IN" | "ANNOUNCEMENT_INVALID" | "ANSWER_ALREADY_SUBMITTED" | "ANSWER_WINDOW_CLOSED" | "API_ROUTE_JSON_REQUIRED" | "ARENA_REQUIRED" | "ARGUMENT_RELATION_REQUIRED" | "ARGUMENT_REQUIRED" | "ARGUMENT_SIZE" | "AUTH_INVALID_CREDENTIALS" | "AUTH_TOKEN_INVALID" | "AVATAR_INVALID" | "AVATAR_NOT_FOUND" | "BANK_IMPORT_INVALID" | "BANK_OWNER_REQUIRED" | "BANK_QUESTION_INVALID" | "BANK_QUESTION_REQUIRED" | "BANK_SCRIPT_QUESTION_LIMIT" | "BANK_SOURCE_QUESTION_REQUIRED" | "BARRAGE_SIZE" | "BUDGET_RANGE" | "CLASSROOM_ASSET_OWNER_REQUIRED" | "CLASSROOM_MEMBERSHIP_REQUIRED" | "CLASSROOM_OWNER_REQUIRED" | "CLASSROOM_PARENT_REQUIRED" | "CLASSROOM_REQUIRED" | "CLASSROOM_SCRIPT_REQUIRED" | "COMPLETE_FINAL_STAGE_REQUIRED" | "CONFIRMABLE_PHASE_REQUIRED" | "COURSE_ACTION_UNAVAILABLE" | "COURSE_CODE_EXHAUSTED" | "COURSE_CODE_NOT_FOUND" | "COURSE_CODE_REQUIRED" | "COURSE_NOT_FOUND" | "CURRENT_GROUP_CONFIGURATION_REQUIRED" | "CURRENT_PASSWORD_INVALID" | "CURRENT_PHASE_ACTIONS" | "CURRENT_POPULATED_ROSTER_REQUIRED" | "CURRENT_ROSTER_DIGEST_REQUIRED" | "CURRENT_ROSTER_REQUIRED" | "CURRENT_SUMMARY_DIGEST_REQUIRED" | "DIALOGUE_PHASE_REQUIRED" | "EMAIL_TAKEN" | "EMAIL_VERIFICATION_REQUIRED" | "ENROLLMENT_NOT_FOUND" | "ENROLL_CODE_NOT_FOUND" | "EXISTING_GROUP_ARGUMENT_REQUIRED" | "EXPANSION_FAILED" | "EXPANSION_LOCKED" | "EXPANSION_STALE" | "EXPANSION_UNAVAILABLE" | "FEEDBACK_MESSAGE_REQUIRED" | "FEEDBACK_NOT_FOUND" | "FEEDBACK_SCREENSHOT_INVALID" | "FEEDBACK_TOO_LONG" | "FOCUS_ID_REQUIRED" | "FOCUS_REQUIRED" | "FOCUS_TURN_REQUIRED" | "FRESH_ARGUMENT_ID_REQUIRED" | "GROUP_ALREADY_SETTLED" | "GROUP_CAPACITY_REQUIRED" | "GROUP_COMMAND_REQUIRED" | "GROUP_INDEX_REQUIRED" | "GROUP_MEMBERSHIP_REQUIRED" | "GROUP_MEMBER_REQUIRED" | "GROUP_MODE_DISABLED" | "GROUP_RUN_REQUIRED" | "GUEST_EXPIRED" | "GUEST_JOIN_DISABLED" | "GUEST_NOT_ALLOWED" | "GUEST_ONLY" | "KNOWN_ACTION_REQUIRED" | "LOBBY_REQUIRED" | "LOGIN_REQUIRED" | "MATERIAL_BUSY" | "MATERIAL_FILE_TOO_LARGE" | "MATERIAL_FILE_TYPE" | "MATERIAL_LINK_BLOCKED" | "MATERIAL_LINK_INVALID" | "MATERIAL_LINK_UNREADABLE" | "MATERIAL_LINK_UNSUPPORTED" | "MATERIAL_NOT_FOUND" | "MATERIAL_PDF_UNREADABLE" | "MATERIAL_SELECTION_INVALID" | "ORIGIN_BINDING_REQUIRED" | "PASSWORD_CHANGE_RATE_LIMITED" | "PASSWORD_CHANGE_UNAVAILABLE" | "PERSONAL_CONFIRM_REQUIRED" | "PERSONAL_DIALOGUE_REQUIRED" | "PERSONAL_RETRY_REQUIRED" | "PERSONAL_TURN_REQUIRED" | "PERSONAL_WINDOW_CLOSED" | "PRACTICE_ACTIVITY_DELETED" | "PRACTICE_DAILY_LIMIT" | "PRACTICE_TOPIC_NOT_FOUND" | "PRACTICE_UNAVAILABLE" | "PREVIEW_REQUIRED" | "PROVIDER_ADAPTER_REQUIRED" | "PROVIDER_AVAILABILITY" | "PROVIDER_BASE_URL_REQUIRED" | "PROVIDER_CREDENTIAL_DECRYPTION" | "PROVIDER_CREDENTIAL_MALFORMED" | "PROVIDER_CREDENTIAL_REENTRY_REQUIRED" | "PROVIDER_CREDENTIAL_REQUIRED" | "PROVIDER_EMPTY_CONTENT" | "PROVIDER_HOST_RESOLUTION" | "PROVIDER_HTTPS_REQUIRED" | "PROVIDER_KEY_SOURCE_REQUIRED" | "PROVIDER_OUTPUT_TRUNCATED" | "PROVIDER_PROFILE_IN_ACCOUNT_SETTINGS" | "PROVIDER_PROFILE_IN_AI_STUDENT" | "PROVIDER_PROFILE_IN_CLASSROOM_SETTINGS" | "PROVIDER_PROFILE_IN_SCRIPT" | "PROVIDER_PROFILE_NAME_TAKEN" | "PROVIDER_PROFILE_OWNER_REQUIRED" | "PROVIDER_PUBLIC_ADDRESS_REQUIRED" | "PROVIDER_REDIRECT_BOUND" | "PROVIDER_REDIRECT_LOCATION" | "PROVIDER_REFUSAL" | "PROVIDER_RESPONSE_SIZE" | "PROVIDER_SCHEMA_MISMATCH" | "PROVIDER_TIMEOUT" | "QUESTION_ID_REQUIRED" | "QUESTION_OPTION_REQUIRED" | "QUESTION_REQUIRED" | "QUOTED_VIEWPOINT_REQUIRED" | "RADAR_DIMENSION_NOT_FOUND" | "RADAR_NOT_READY" | "RATE_LIMITED" | "SCENARIO_AI_PROFILE_REQUIRED" | "SCRIPT_ASSIST_DRAFT_SIZE" | "SCRIPT_ASSIST_INVALID_OUTPUT" | "SCRIPT_ASSIST_MODEL_REQUIRED" | "SCRIPT_ASSIST_PROVIDER_REQUIRED" | "SCRIPT_OWNER_REQUIRED" | "SCRIPT_SAMPLES_UNAVAILABLE" | "SESSION_CSRF_REQUIRED" | "SOLO_ACTION_UNAVAILABLE" | "SOLO_ATTEMPT_NOT_FOUND" | "SOLO_MESSAGE_LIMIT" | "SOLO_REVISE_HINT_INVALID" | "SOLO_SEARCH_FAILED" | "SOLO_SEARCH_LIMIT" | "SOLO_SEARCH_NOT_FOUND" | "SOLO_SEARCH_REFUSED" | "SOLO_SEARCH_UNAVAILABLE" | "SOLO_STEP_NOT_READY" | "SOLO_SUMMARY_STALE" | "STARTED_CLASSROOM_REQUIRED" | "STATEMENT_LENGTH_1_TO_12000" | "STUDENT_MEMBERSHIP_REQUIRED" | "SUMMARY_PHASE_REQUIRED" | "SYSTEM_AI_ADAPTER_INVALID" | "SYSTEM_AI_BASE_URL_INVALID" | "SYSTEM_AI_BASE_URL_NOT_ALLOWED" | "SYSTEM_AI_BASE_URL_REQUIRED" | "SYSTEM_AI_CHANGED" | "SYSTEM_AI_KEY_INVALID" | "SYSTEM_AI_KEY_MALFORMED" | "SYSTEM_AI_KEY_REQUIRED" | "SYSTEM_AI_MODEL_INVALID" | "SYSTEM_AI_MODEL_NOT_FOUND" | "SYSTEM_AI_MODEL_REQUIRED" | "SYSTEM_AI_NOT_CONFIGURED" | "SYSTEM_AI_QUOTA" | "SYSTEM_AI_TIMEOUT" | "SYSTEM_AI_UNREACHABLE" | "TEACHER_BANK_DUPLICATE" | "TEACHER_BANK_ITEM_NOT_FOUND" | "TEACHER_MEMBERSHIP_REQUIRED" | "TEACHER_TEMPORARY_ALIAS_CONFIRMATION_REQUIRED" | "TRANSLATION_CHANGED" | "TRANSLATION_IN_PROGRESS" | "TRANSLATION_LOCKED" | "TRANSLATION_SOURCE_CHANGED" | "TRANSLATION_TOO_LONG" | "TRANSLATION_UNAVAILABLE" | "TRIAL_UNAVAILABLE" | "TYPED_STATEMENT_AND_PARENT_IDS_REQUIRED" | "USERNAME_TAKEN" | "VOICE_AI_ADAPTER_INVALID" | "VOICE_AI_CHANGED" | "VOICE_AI_KEY_INVALID" | "VOICE_AI_KEY_MALFORMED" | "VOICE_AI_KEY_REQUIRED" | "VOICE_AI_MODEL_INVALID" | "VOICE_AI_MODEL_NOT_FOUND" | "VOICE_AI_MODEL_REQUIRED" | "VOICE_AI_NOT_CONFIGURED" | "VOICE_AI_QUOTA" | "VOICE_AI_TIMEOUT" | "VOICE_AI_UNREACHABLE" | "VOICE_AI_VOICE_INVALID" | "VOICE_AI_VOICE_NOT_FOUND" | "VOICE_MODE_DISABLED" | "VOICE_TIME_USED_UP";
