use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{future::Future, pin::Pin};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{AppError, MeasurementPeriodReport, question_visible_to_agent, sha256_hex};

#[derive(Debug, Clone, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct CorrectionRequest {
    pub report_id: Uuid,
    pub target_id: Uuid,
    pub mention_index: usize,
    pub source_id: Uuid,
    pub source_version_id: Uuid,
    pub source_quote: String,
    pub suggestion: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MeasurementCorrection {
    pub id: String,
    pub report_id: Uuid,
    pub target_id: Uuid,
    pub name: String,
    pub kind: String,
    pub description_quote: String,
    pub source_id: Uuid,
    pub source_version_id: Uuid,
    pub source_name: String,
    pub source_quote: String,
    pub suggestion: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CorrectionVerdict {
    Corrected,
    StillInaccurate,
    InsufficientEvidence,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CorrectionFinding {
    pub verdict: CorrectionVerdict,
    pub reason: String,
    pub evidence_quote: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CorrectionAssessment {
    #[serde(flatten)]
    pub key: AssessmentKey,
    pub assessed_at: DateTime<Utc>,
    #[serde(flatten)]
    pub finding: CorrectionFinding,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AssessmentEvidence {
    pub correction: MeasurementCorrection,
    pub assessment: CorrectionAssessment,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, ToSchema)]
pub struct AssessmentKey {
    pub correction_id: String,
    pub retest_report_id: Uuid,
    pub retest_target_id: Uuid,
}

pub type AssessOnce<'a> =
    Pin<Box<dyn Future<Output = Result<CorrectionFinding, AppError>> + Send + 'a>>;

impl CorrectionRequest {
    pub fn resolve(
        self,
        report: &MeasurementPeriodReport,
        source_name: String,
        text: &str,
    ) -> Result<MeasurementCorrection, AppError> {
        let sample = report
            .samples
            .iter()
            .find(|s| s.target_id == self.target_id)
            .ok_or_else(|| AppError::not_found("measurement sample not found"))?;
        if !question_visible_to_agent(
            sample.question_binding.as_ref(),
            &sample.conditions.question_set_version,
        ) {
            return Err(AppError::invalid_request("select a routine measurement"));
        }
        let missing = || AppError::invalid_request("select a verified description in the report");
        let mention = sample
            .mentions
            .as_ref()
            .filter(|m| m["status"] == "verified")
            .and_then(|m| m["items"].get(self.mention_index))
            .ok_or_else(missing)?;
        let quote = mention["description_quote"].as_str().ok_or_else(missing)?;
        if self.source_quote.trim().is_empty() || !text.contains(&self.source_quote) {
            return Err(AppError::invalid_request(
                "select a passage from this source version",
            ));
        }
        if self.suggestion.trim().is_empty() {
            return Err(AppError::invalid_request("provide a suggested correction"));
        }
        let key = format!(
            "{}:{}:{}:{}:{}",
            report.report_id,
            self.target_id,
            self.mention_index,
            self.source_version_id,
            self.source_quote
        );
        Ok(MeasurementCorrection {
            id: sha256_hex(key.as_bytes()),
            report_id: report.report_id,
            target_id: self.target_id,
            name: mention["name"].as_str().ok_or_else(missing)?.to_owned(),
            kind: mention["kind"].as_str().ok_or_else(missing)?.to_owned(),
            description_quote: quote.to_owned(),
            source_id: self.source_id,
            source_version_id: self.source_version_id,
            source_name,
            source_quote: self.source_quote,
            suggestion: self.suggestion,
            created_at: Utc::now(),
        })
    }
}
