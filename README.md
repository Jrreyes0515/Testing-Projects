# Existing-schema Business Plan DBM adapter

This supersedes the previously proposed business_plans/business_plan_sections tables. It uses the actual E-ICRS dynamic template design.

Integrate BusinessPlanRepository into DBM and BusinessPlanService into Coordinator. The FE requests a template by season, GOCC and template code; Coordinator returns the dynamic section/field definitions and existing field values. Saving validates field codes against REF_TBL_TEMPLATE_FIELDS and upserts one TBL_REPORT_DATA row per field. Submit verifies required fields, updates TBL_SUBMISSIONS, writes TBL_SUBMISSION_STATUS_LOGS, and writes TBL_AUDIT_LOGS in one transaction.
