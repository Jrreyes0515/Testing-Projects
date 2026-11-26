/* DBM adapter for the existing E-ICRS schema. SQL Server-style queries are used. */
export class BusinessPlanRepository {
  constructor(db){this.db=db}

  async getApplicableTemplate({seasonNo,goccCode,templateCode}){
    const [rows]=await this.db.query(`
      SELECT TOP 1 t.NO AS templateNo,t.TEMPLATE_CODE AS templateCode,t.TEMPLATE_NAME AS templateName,
        t.VERSION AS templateVersion,s.NO AS seasonNo,s.SEASON_CODE AS seasonCode,s.SEASON_NAME AS seasonName,
        s.YEAR AS planningYear,a.IS_REQUIRED AS isRequired,a.SUBMISSION_NO AS submissionNo
      FROM TBL_GOCC_REPORT_ASSIGNMENTS a
      JOIN REF_TBL_SEASONS s ON s.NO=a.SEASON_NO AND s.IS_ACTIVE=1
      JOIN REF_TBL_TEMPLATES t ON t.NO=a.TEMPLATE_NO AND t.IS_ACTIVE=1
      JOIN REF_TBL_SEASON_TEMPLATES st ON st.SEASON_NO=a.SEASON_NO AND st.TEMPLATE_NO=a.TEMPLATE_NO AND st.IS_ACTIVE=1
      WHERE a.SEASON_NO=? AND a.GOCC_CODE=? AND t.TEMPLATE_CODE=?
      ORDER BY st.SORT_ORDER,t.VERSION DESC`,[seasonNo,goccCode,templateCode]);
    return rows[0]??null;
  }

  async getTemplateDefinition(templateNo){
    const [rows]=await this.db.query(`
      SELECT s.NO AS sectionNo,s.SECTION_CODE AS sectionCode,s.SECTION_NAME AS sectionName,
        s.SORT_ORDER AS sectionSort,f.NO AS fieldNo,f.FIELD_CODE AS fieldCode,
        f.FIELD_TYPE AS fieldType,f.IS_REQUIRED AS isRequired,f.IS_READ_ONLY AS isReadOnly,
        f.FORMULA_EXPRESSION AS formulaExpression,f.VALIDATION_RULE AS validationRule,
        f.SORT_ORDER AS fieldSort
      FROM REF_TBL_TEMPLATE_SECTIONS s
      LEFT JOIN REF_TBL_TEMPLATE_FIELDS f ON f.SECTION_NO=s.NO AND f.IS_ACTIVE=1
      WHERE s.TEMPLATE_NO=? AND s.IS_ACTIVE=1
      ORDER BY s.SORT_ORDER,f.SORT_ORDER`,[templateNo]);
    const map=new Map();
    for(const r of rows){if(!map.has(r.sectionNo))map.set(r.sectionNo,{sectionNo:r.sectionNo,sectionCode:r.sectionCode,sectionName:r.sectionName,sortOrder:r.sectionSort,fields:[]});if(r.fieldNo)map.get(r.sectionNo).fields.push({fieldNo:r.fieldNo,fieldCode:r.fieldCode,fieldType:r.fieldType,isRequired:Boolean(r.isRequired),isReadOnly:Boolean(r.isReadOnly),formulaExpression:r.formulaExpression,validationRule:r.validationRule,sortOrder:r.fieldSort})}
    return[...map.values()];
  }

  async getOrCreateDraftSubmission({seasonNo,templateNo,goccCode,userNo,userEmail}){
    const c=await this.db.getConnection();
    try{await c.beginTransaction();
      const [found]=await c.query(`SELECT TOP 1 * FROM TBL_SUBMISSIONS WITH (UPDLOCK,HOLDLOCK) WHERE SEASON_NO=? AND TEMPLATE_NO=? AND GOCC_CODE=? AND CURRENT_STATUS IN ('DRAFT','RETURNED') ORDER BY NO DESC`,[seasonNo,templateNo,goccCode]);
      if(found[0]){await c.commit();return found[0]}
      const code=`SUB-${new Date().getFullYear()}-${goccCode}-${String(Date.now()).slice(-6)}`;
      const result=await c.query(`INSERT INTO TBL_SUBMISSIONS(SUBMISSION_CODE,GOCC_CODE,SEASON_NO,TEMPLATE_NO,SUBMITTED_BY,CURRENT_STATUS,SUBMISSION_DATE,CREATED_BY,CREATED_DATE) OUTPUT INSERTED.* VALUES(?,?,?,?,?,'DRAFT',NULL,?,GETDATE())`,[code,goccCode,seasonNo,templateNo,userNo,userEmail]);
      const created=result[0]?.[0]??result.recordset?.[0];
      await c.query(`INSERT INTO TBL_SUBMISSION_STATUS_LOGS(SUBMISSION_NO,FROM_STATUS,TO_STATUS,ACTION,ACTIONED_BY,ACTION_DATE,REMARKS) VALUES(?,NULL,'DRAFT','CREATE',?,GETDATE(),?)`,[created.NO,userNo,'Business Plan draft created']);
      await c.commit();return created;
    }catch(e){await c.rollback();throw e}finally{c.release()}
  }

  async getSubmissionData(submissionNo){
    const [rows]=await this.db.query(`SELECT d.NO,d.SUBMISSION_NO,d.TEMPLATE_FIELD_NO,f.FIELD_CODE,f.FIELD_TYPE,d.FIELD_VALUE,d.IS_COMPUTED,d.CREATED_BY,d.CREATED_DATE,d.MODIFIED_BY,d.MODIFIED_DATE,s.SECTION_CODE FROM TBL_REPORT_DATA d JOIN REF_TBL_TEMPLATE_FIELDS f ON f.NO=d.TEMPLATE_FIELD_NO JOIN REF_TBL_TEMPLATE_SECTIONS s ON s.NO=f.SECTION_NO WHERE d.SUBMISSION_NO=? ORDER BY s.SORT_ORDER,f.SORT_ORDER`,[submissionNo]);
    return rows;
  }

  async saveFields({submission,user,fieldValues,action='SAVE_DRAFT',ipAddress=null,userAgent=null}){
    const c=await this.db.getConnection();
    try{await c.beginTransaction();
      const [locked]=await c.query(`SELECT * FROM TBL_SUBMISSIONS WITH (UPDLOCK,HOLDLOCK) WHERE NO=?`,[submission.NO]);const current=locked[0];
      if(!current)throw Object.assign(new Error('Submission not found'),{status:404});
      if(current.GOCC_CODE!==user.goccCode)throw Object.assign(new Error('Users cannot change another GOCC submission'),{status:403});
      if(!['DRAFT','RETURNED'].includes(current.CURRENT_STATUS))throw Object.assign(new Error(`Submission status ${current.CURRENT_STATUS} is read-only`),{status:409});
      const [defs]=await c.query(`SELECT f.NO fieldNo,f.FIELD_CODE fieldCode,f.FIELD_TYPE fieldType,f.IS_REQUIRED isRequired,f.IS_READ_ONLY isReadOnly,f.FORMULA_EXPRESSION formulaExpression,f.VALIDATION_RULE validationRule FROM REF_TBL_TEMPLATE_FIELDS f JOIN REF_TBL_TEMPLATE_SECTIONS s ON s.NO=f.SECTION_NO WHERE s.TEMPLATE_NO=? AND f.IS_ACTIVE=1 AND s.IS_ACTIVE=1`,[current.TEMPLATE_NO]);
      const byCode=new Map(defs.map(x=>[x.fieldCode,x]));
      for(const [fieldCode,value] of Object.entries(fieldValues)){
        const def=byCode.get(fieldCode);if(!def)throw Object.assign(new Error(`Unknown field ${fieldCode}`),{status:400});
        if(def.isReadOnly&&!def.formulaExpression)throw Object.assign(new Error(`${fieldCode} is read-only`),{status:400});
        const stored=serializeValue(value,def.fieldType);
        await c.query(`MERGE TBL_REPORT_DATA AS target USING (SELECT ? SUBMISSION_NO,? TEMPLATE_FIELD_NO) AS source ON target.SUBMISSION_NO=source.SUBMISSION_NO AND target.TEMPLATE_FIELD_NO=source.TEMPLATE_FIELD_NO WHEN MATCHED THEN UPDATE SET FIELD_VALUE=?,IS_COMPUTED=0,MODIFIED_BY=?,MODIFIED_DATE=GETDATE() WHEN NOT MATCHED THEN INSERT(SUBMISSION_NO,TEMPLATE_NO,TEMPLATE_FIELD_NO,FIELD_VALUE,IS_COMPUTED,CREATED_BY,CREATED_DATE) VALUES(?,?,?,?,0,?,GETDATE());`,[current.NO,def.fieldNo,stored,user.email,current.NO,current.TEMPLATE_NO,def.fieldNo,stored,user.email]);
      }
      await c.query(`UPDATE TBL_SUBMISSIONS SET MODIFIED_BY=?,MODIFIED_DATE=GETDATE() WHERE NO=?`,[user.email,current.NO]);
      await c.query(`INSERT INTO TBL_AUDIT_LOGS(USER_NO,MODULE,ACTION_TYPE,RECORD_TABLE,RECORD_ID,OLD_VALUE,NEW_VALUE,IP_ADDRESS,USER_AGENT,CREATED_DATE) VALUES(?,'BUSINESS_PLAN',?,'TBL_SUBMISSIONS',?,?,?, ?,?,GETDATE())`,[user.userNo,action,String(current.NO),JSON.stringify({status:current.CURRENT_STATUS}),JSON.stringify({changedFields:Object.keys(fieldValues)}),ipAddress,userAgent]);
      await c.commit();return{submissionNo:current.NO,status:current.CURRENT_STATUS,updatedBy:user.email,updatedAt:new Date().toISOString()};
    }catch(e){await c.rollback();throw e}finally{c.release()}
  }

  async submit({submissionNo,user,remarks=null,ipAddress=null,userAgent=null}){
    const c=await this.db.getConnection();
    try{await c.beginTransaction();
      const [locked]=await c.query(`SELECT * FROM TBL_SUBMISSIONS WITH (UPDLOCK,HOLDLOCK) WHERE NO=?`,[submissionNo]);const s=locked[0];if(!s)throw Object.assign(new Error('Submission not found'),{status:404});if(s.GOCC_CODE!==user.goccCode)throw Object.assign(new Error('Cross-GOCC submission is forbidden'),{status:403});if(!['DRAFT','RETURNED'].includes(s.CURRENT_STATUS))throw Object.assign(new Error(`Cannot submit from ${s.CURRENT_STATUS}`),{status:409});
      const missing=await requiredFieldsMissing(c,s.NO,s.TEMPLATE_NO);if(missing.length)throw Object.assign(new Error(`Required fields missing: ${missing.join(', ')}`),{status:422,missing});
      const action=s.CURRENT_STATUS==='RETURNED'?'RESUBMIT':'SUBMIT';
      await c.query(`UPDATE TBL_SUBMISSIONS SET CURRENT_STATUS='SUBMITTED',SUBMITTED_BY=?,SUBMISSION_DATE=COALESCE(SUBMISSION_DATE,GETDATE()),REMARKS=?,MODIFIED_BY=?,MODIFIED_DATE=GETDATE() WHERE NO=?`,[user.userNo,remarks,user.email,s.NO]);
      await c.query(`INSERT INTO TBL_SUBMISSION_STATUS_LOGS(SUBMISSION_NO,FROM_STATUS,TO_STATUS,ACTION,ACTIONED_BY,ACTION_DATE,REMARKS) VALUES(?,?,'SUBMITTED',?,?,GETDATE(),?)`,[s.NO,s.CURRENT_STATUS,action,user.userNo,remarks]);
      await c.query(`INSERT INTO TBL_AUDIT_LOGS(USER_NO,MODULE,ACTION_TYPE,RECORD_TABLE,RECORD_ID,OLD_VALUE,NEW_VALUE,IP_ADDRESS,USER_AGENT,CREATED_DATE) VALUES(?,'BUSINESS_PLAN',?,'TBL_SUBMISSIONS',?,?,?, ?,?,GETDATE())`,[user.userNo,action,String(s.NO),JSON.stringify({status:s.CURRENT_STATUS}),JSON.stringify({status:'SUBMITTED'}),ipAddress,userAgent]);
      await c.commit();return{submissionNo:s.NO,status:'SUBMITTED',submittedBy:user.email,submittedAt:new Date().toISOString()};
    }catch(e){await c.rollback();throw e}finally{c.release()}
  }
}

async function requiredFieldsMissing(c,submissionNo,templateNo){const [rows]=await c.query(`SELECT f.FIELD_CODE FROM REF_TBL_TEMPLATE_FIELDS f JOIN REF_TBL_TEMPLATE_SECTIONS s ON s.NO=f.SECTION_NO LEFT JOIN TBL_REPORT_DATA d ON d.SUBMISSION_NO=? AND d.TEMPLATE_FIELD_NO=f.NO WHERE s.TEMPLATE_NO=? AND s.IS_ACTIVE=1 AND f.IS_ACTIVE=1 AND f.IS_REQUIRED=1 AND f.IS_READ_ONLY=0 AND (d.NO IS NULL OR NULLIF(LTRIM(RTRIM(d.FIELD_VALUE)),'') IS NULL) ORDER BY s.SORT_ORDER,f.SORT_ORDER`,[submissionNo,templateNo]);return rows.map(x=>x.FIELD_CODE)}
function serializeValue(value,type){if(value===null||value===undefined)return null;if(['TABLE','JSON','MULTISELECT'].includes(String(type).toUpperCase()))return JSON.stringify(value);if(typeof value==='object')return JSON.stringify(value);return String(value)}
