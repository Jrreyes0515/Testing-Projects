# Revised DBM alignment

Use the existing schema, not new Business Plan tables.

- TBL_SUBMISSIONS: one master row per GOCC + season + template submission. CURRENT_STATUS, SUBMITTED_BY, SUBMISSION_DATE, CREATED_BY/DATE and MODIFIED_BY/DATE provide lifecycle identity and timestamps.
- TBL_REPORT_DATA: one row per TEMPLATE_FIELD_NO. FIELD_VALUE stores scalar text or serialized JSON for approved TABLE/JSON/MULTISELECT field types. IS_COMPUTED marks formula results.
- REF_TBL_TEMPLATE_SECTIONS: section display grouping and SORT_ORDER.
- REF_TBL_TEMPLATE_FIELDS: rendering type, required/read-only flags, formula, validation and field order.
- TBL_SUBMISSION_STATUS_LOGS: immutable lifecycle transitions.
- TBL_AUDIT_LOGS: every create/update/submit activity, including changed field codes and client metadata.
- TBL_FILES: supporting file metadata, linked by SUBMISSION_NO.
- TBL_GOCC_REPORT_ASSIGNMENTS + REF_TBL_SEASON_TEMPLATES: determine applicability and prescribed order for Proposed/Final seasons.

Recommended constraints/indexes if not already present:
1. Unique TBL_REPORT_DATA(SUBMISSION_NO,TEMPLATE_FIELD_NO).
2. Index TBL_SUBMISSIONS(GOCC_CODE,SEASON_NO,TEMPLATE_NO,CURRENT_STATUS).
3. Unique active assignment logic for GOCC_CODE+SEASON_NO+TEMPLATE_NO.
4. Unique REF_TBL_TEMPLATE_SECTIONS(TEMPLATE_NO,SECTION_CODE).
5. Unique REF_TBL_TEMPLATE_FIELDS(SECTION_NO,FIELD_CODE).

Important modeling note: repeating tables such as Directors, Risks and PPP projects can either be stored as one JSON/TABLE field row or expanded into child-row semantics. With the current schema, define one REF_TBL_TEMPLATE_FIELDS row with FIELD_TYPE='TABLE' and store the complete array as JSON in FIELD_VALUE. This keeps one row per defined field and avoids inventing child tables.
