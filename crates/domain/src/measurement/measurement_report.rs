//! Cycle-free, immutable reports over independent project measurement plans.
//! Evaluation evidence stays in reports; this is not an optimizer input.

use std::collections::{BTreeMap, BTreeSet};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::{
    AppError, EffectiveObservation, FrozenQuestionBinding, MeasurementPeriodSearchSample,
    MeasurementPeriodSearchSection, ProjectId, TenantScope,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MeasurementPeriodWindow {
    pub start_at: DateTime<Utc>,
    pub end_at: DateTime<Utc>,
    pub report_timezone: String,
}

impl MeasurementPeriodWindow {
    pub fn validate(&self, now: DateTime<Utc>) -> Result<(), AppError> {
        if self.start_at >= self.end_at
            || self.end_at > now
            || self.report_timezone.parse::<chrono_tz::Tz>().is_err()
        {
            return Err(AppError::invalid_request(
                "invalid measurement report window or timezone",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct MeasurementReportQuestionSet {
    pub question_set_id: Uuid,
    pub question_set_version_id: Uuid,
}

impl MeasurementReportQuestionSet {
    pub fn matches(&self, binding: Option<&FrozenQuestionBinding>) -> bool {
        binding.is_some_and(|binding| {
            binding.reference.question_set_id == self.question_set_id
                && binding.reference.question_set_version_id == self.question_set_version_id
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MeasurementReportConditions {
    pub question: String,
    pub provider: String,
    pub model: String,
    pub surface: String,
    pub search_mode: String,
    pub protocol_version: String,
    pub question_set_version: String,
    pub market: String,
    pub language: String,
    pub sample_ordinal: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MeasurementPeriodSample {
    pub plan_id: Uuid,
    pub target_id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempt_id: Option<Uuid>,
    pub comparison_key: String,
    pub conditions: MeasurementReportConditions,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question_binding: Option<FrozenQuestionBinding>,
    pub scheduled_at: DateTime<Utc>,
    /// Frozen original outcome, never upgraded by a later interpretation.
    pub original_status: String,
    /// Independently validated original live receipt, not saved-analysis success.
    pub observed_live: bool,
    pub observation: Option<EffectiveObservation>,
    /// Grounded recommendation payload from the effective observation revision.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommendations: Option<serde_json::Value>,
    /// Grounded mention payload, including coverage, from that same revision.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mentions: Option<serde_json::Value>,
    /// Subjects of an ad hoc question from this same saved analysis.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub named_entities: Option<Vec<crate::QuestionSubject>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub search_queries: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MeasurementPeriodCoverage {
    pub planned: u64,
    pub counts: BTreeMap<String, u64>,
    pub grounded_saved_analysis: u64,
    pub observed_live: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MeasurementPeriodPreviewKind {
    MeasurementPeriodPreview,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum MeasurementPeriodReportKind {
    MeasurementPeriod,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MeasurementPeriodPreview {
    pub kind: MeasurementPeriodPreviewKind,
    pub project_id: ProjectId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub question_set: Option<MeasurementReportQuestionSet>,
    pub report_window_start_at: DateTime<Utc>,
    pub report_window_end_at: DateTime<Utc>,
    pub report_timezone: String,
    pub evidence_as_of: DateTime<Utc>,
    pub generated_at: DateTime<Utc>,
    pub input_hash: String,
    pub coverage: MeasurementPeriodCoverage,
    pub samples: Vec<MeasurementPeriodSample>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search: Option<MeasurementPeriodSearchSection>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MeasurementPeriodReport {
    pub kind: MeasurementPeriodReportKind,
    pub report_id: Uuid,
    pub project_id: ProjectId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub question_set: Option<MeasurementReportQuestionSet>,
    pub revision: u32,
    pub correction_of: Option<Uuid>,
    pub report_window_start_at: DateTime<Utc>,
    pub report_window_end_at: DateTime<Utc>,
    pub report_timezone: String,
    pub evidence_as_of: DateTime<Utc>,
    pub generated_at: DateTime<Utc>,
    pub input_hash: String,
    pub coverage: MeasurementPeriodCoverage,
    pub samples: Vec<MeasurementPeriodSample>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search: Option<MeasurementPeriodSearchSection>,
}

/// Catalog identity from stored report columns; opening a report validates its snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct MeasurementPeriodReportSummary {
    pub report_id: Uuid,
    pub project_id: ProjectId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub question_set: Option<MeasurementReportQuestionSet>,
    pub revision: u32,
    pub correction_of: Option<Uuid>,
    pub report_window_start_at: DateTime<Utc>,
    pub report_window_end_at: DateTime<Utc>,
    pub report_timezone: String,
    pub evidence_as_of: DateTime<Utc>,
}

impl From<&MeasurementPeriodReport> for MeasurementPeriodReportSummary {
    fn from(report: &MeasurementPeriodReport) -> Self {
        Self {
            report_id: report.report_id,
            project_id: report.project_id,
            question_set: report.question_set.clone(),
            revision: report.revision,
            correction_of: report.correction_of,
            report_window_start_at: report.report_window_start_at,
            report_window_end_at: report.report_window_end_at,
            report_timezone: report.report_timezone.clone(),
            evidence_as_of: report.evidence_as_of,
        }
    }
}

impl MeasurementPeriodReport {
    pub fn window(&self) -> MeasurementPeriodWindow {
        MeasurementPeriodWindow {
            start_at: self.report_window_start_at,
            end_at: self.report_window_end_at,
            report_timezone: self.report_timezone.clone(),
        }
    }
}

pub fn preview_measurement_period(
    scope: &TenantScope,
    window: &MeasurementPeriodWindow,
    question_set: Option<MeasurementReportQuestionSet>,
    samples: Vec<MeasurementPeriodSample>,
    now: DateTime<Utc>,
) -> Result<MeasurementPeriodPreview, AppError> {
    preview_measurement_period_with_search(scope, window, question_set, samples, None, now)
}

pub fn preview_measurement_period_with_search(
    scope: &TenantScope,
    window: &MeasurementPeriodWindow,
    question_set: Option<MeasurementReportQuestionSet>,
    samples: Vec<MeasurementPeriodSample>,
    search_samples: Option<Vec<MeasurementPeriodSearchSample>>,
    now: DateTime<Utc>,
) -> Result<MeasurementPeriodPreview, AppError> {
    preview_measurement_period_at_cutoff(
        scope,
        window,
        question_set,
        samples,
        search_samples,
        now,
        now,
    )
}

/// Project evidence at a fixed cutoff, independently of when the report is generated.
/// Generation time is metadata, not an evidence eligibility or identity input.
pub fn preview_measurement_period_at_cutoff(
    scope: &TenantScope,
    window: &MeasurementPeriodWindow,
    question_set: Option<MeasurementReportQuestionSet>,
    mut samples: Vec<MeasurementPeriodSample>,
    search_samples: Option<Vec<MeasurementPeriodSearchSample>>,
    evidence_as_of: DateTime<Utc>,
    generated_at: DateTime<Utc>,
) -> Result<MeasurementPeriodPreview, AppError> {
    let project_id = scope
        .project_id
        .ok_or_else(|| AppError::forbidden("project scope required"))?;
    validate_measurement_period_clocks(window, evidence_as_of, generated_at)?;
    samples.sort_by_key(|sample| sample.target_id);
    let mut seen = BTreeSet::new();
    let mut coverage = MeasurementPeriodCoverage::default();
    for sample in &mut samples {
        if question_set
            .as_ref()
            .is_some_and(|selected| !selected.matches(sample.question_binding.as_ref()))
            || !seen.insert(sample.target_id)
            || sample.scheduled_at < window.start_at
            || sample.scheduled_at >= window.end_at
            || sample.comparison_key.trim().is_empty()
            || ![
                "pending",
                "unknown",
                "observed",
                "refused",
                "missing",
                "failed",
                "login_required",
                "unsupported",
            ]
            .contains(&sample.original_status.as_str())
        {
            return Err(AppError::invalid_request(
                "invalid measurement report sample",
            ));
        }
        if sample.observed_live
            && (sample.original_status != "observed" || sample.attempt_id.is_none())
        {
            return Err(AppError::invalid_request(
                "invalid original observation provenance",
            ));
        }
        if sample.observation.as_ref().is_some_and(|observation| {
            sample.attempt_id.is_none()
                || observation.observed_at < window.start_at
                || observation.observed_at >= window.end_at
                || observation.observed_at > observation.received_at
                || observation.received_at > evidence_as_of
                || observation.provenance.as_ref().is_some_and(|source| {
                    source.observed_at != observation.observed_at
                        || source.analyzed_at > evidence_as_of
                        || source.analyzed_at < observation.observed_at
                        || source.actual_model.trim().is_empty()
                        || source.source_sha256.len() != 64
                        || !source.source_sha256.bytes().all(|b| b.is_ascii_hexdigit())
                })
                || (observation.provenance.is_none() && !sample.observed_live)
        }) {
            sample.observation = None;
        }
        if sample
            .observation
            .as_ref()
            .is_none_or(|observation| observation.provenance.is_none())
        {
            sample.recommendations = None;
            sample.mentions = None;
            sample.named_entities = None;
            sample.search_queries.clear();
        }
        coverage.planned += 1;
        *coverage
            .counts
            .entry(sample.original_status.clone())
            .or_default() += 1;
        coverage.observed_live += u64::from(sample.observed_live);
        coverage.grounded_saved_analysis += u64::from(
            sample
                .observation
                .as_ref()
                .is_some_and(|observation| observation.provenance.is_some()),
        );
    }
    if question_set.as_ref().is_some_and(|selected| {
        search_samples.as_ref().is_some_and(|samples| {
            samples
                .iter()
                .any(|sample| !selected.matches(sample.cohort.question_binding.as_ref()))
        })
    }) {
        return Err(AppError::invalid_request(
            "search sample outside report question set",
        ));
    }
    let search = search_samples
        .map(|samples| {
            super::measurement_report_search::measurement_period_search_section(
                samples,
                window,
                evidence_as_of,
            )
        })
        .transpose()?;
    let bytes = serde_json::to_vec(&(window, &question_set, &samples, &search))
        .map_err(|_| AppError::invalid_request("measurement report cannot be serialized"))?;
    Ok(MeasurementPeriodPreview {
        kind: MeasurementPeriodPreviewKind::MeasurementPeriodPreview,
        project_id,
        question_set,
        report_window_start_at: window.start_at,
        report_window_end_at: window.end_at,
        report_timezone: window.report_timezone.clone(),
        evidence_as_of,
        generated_at,
        input_hash: hex::encode(Sha256::digest(bytes)),
        coverage,
        samples,
        search,
    })
}

fn validate_measurement_period_clocks(
    window: &MeasurementPeriodWindow,
    evidence_as_of: DateTime<Utc>,
    generated_at: DateTime<Utc>,
) -> Result<(), AppError> {
    window.validate(evidence_as_of)?;
    if evidence_as_of > generated_at {
        return Err(AppError::invalid_request(
            "measurement report evidence time exceeds generation time",
        ));
    }
    Ok(())
}

pub fn freeze_measurement_period(
    scope: &TenantScope,
    preview: MeasurementPeriodPreview,
    revision: u32,
    correction_of: Option<Uuid>,
) -> Result<MeasurementPeriodReport, AppError> {
    if scope.project_id != Some(preview.project_id)
        || revision == 0
        || (revision == 1) != correction_of.is_none()
    {
        return Err(AppError::invalid_request(
            "invalid measurement report revision",
        ));
    }
    validate_measurement_period_clocks(
        &MeasurementPeriodWindow {
            start_at: preview.report_window_start_at,
            end_at: preview.report_window_end_at,
            report_timezone: preview.report_timezone.clone(),
        },
        preview.evidence_as_of,
        preview.generated_at,
    )?;
    let digest = Sha256::digest(
        serde_json::to_vec(&(
            "measurement-period-v1",
            scope.operator_id,
            scope.tenant_id,
            preview.project_id,
            &preview.question_set,
            preview.report_window_start_at,
            preview.report_window_end_at,
            &preview.report_timezone,
            revision,
        ))
        .map_err(|_| {
            AppError::invalid_request("measurement report identity cannot be serialized")
        })?,
    );
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(MeasurementPeriodReport {
        kind: MeasurementPeriodReportKind::MeasurementPeriod,
        report_id: Uuid::from_bytes(bytes),
        project_id: preview.project_id,
        question_set: preview.question_set,
        revision,
        correction_of,
        report_window_start_at: preview.report_window_start_at,
        report_window_end_at: preview.report_window_end_at,
        report_timezone: preview.report_timezone,
        evidence_as_of: preview.evidence_as_of,
        generated_at: preview.generated_at,
        input_hash: preview.input_hash,
        coverage: preview.coverage,
        samples: preview.samples,
        search: preview.search,
    })
}

pub fn validate_measurement_period_correction(
    existing: &[MeasurementPeriodReport],
    proposed: &MeasurementPeriodReport,
) -> Result<(), AppError> {
    validate_measurement_period_clocks(
        &proposed.window(),
        proposed.evidence_as_of,
        proposed.generated_at,
    )?;
    if proposed.revision == 1 && proposed.correction_of.is_none() {
        return Ok(());
    }
    let parent = existing
        .iter()
        .find(|row| Some(row.report_id) == proposed.correction_of)
        .ok_or_else(|| AppError::conflict("measurement report correction parent not found"))?;
    if parent.project_id != proposed.project_id
        || parent.question_set != proposed.question_set
        || parent.window() != proposed.window()
        || parent.revision + 1 != proposed.revision
        || parent.evidence_as_of > proposed.evidence_as_of
        || parent.samples.len() != proposed.samples.len()
        || match (&parent.search, &proposed.search) {
            (None, None) => false,
            (Some(before), Some(after)) => {
                before.schema_version != after.schema_version
                    || before.samples.len() != after.samples.len()
                    || before
                        .samples
                        .iter()
                        .zip(&after.samples)
                        .any(|(before, after)| before.cohort != after.cohort)
            }
            _ => true,
        }
        || parent
            .samples
            .iter()
            .zip(&proposed.samples)
            .any(|(before, after)| {
                before.plan_id != after.plan_id
                    || before.target_id != after.target_id
                    || before.comparison_key != after.comparison_key
                    || before.question_binding != after.question_binding
                    || before.conditions != after.conditions
                    || before.scheduled_at != after.scheduled_at
            })
        || existing.iter().any(|row| {
            row.window() == proposed.window()
                && row.question_set == proposed.question_set
                && row.revision >= proposed.revision
        })
    {
        return Err(AppError::conflict(
            "measurement report correction parent is not latest",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ObservationAnalysisSource, SavedAnalysisProvenance};
    use chrono::Duration;

    #[test]
    fn period_projection_keeps_original_counts_and_rejects_late_or_unbound_interpretations() {
        let now = DateTime::from_timestamp(1_700_000_000, 0).unwrap();
        let scope = TenantScope::new(
            Uuid::new_v4().into(),
            Uuid::new_v4().into(),
            Some(Uuid::new_v4().into()),
        );
        let window = MeasurementPeriodWindow {
            start_at: now - Duration::days(7),
            end_at: now,
            report_timezone: "UTC".into(),
        };
        let observed = now - Duration::hours(1);
        let mut sample = MeasurementPeriodSample {
            plan_id: Uuid::new_v4(),
            target_id: Uuid::new_v4(),
            attempt_id: Some(Uuid::new_v4()),
            comparison_key: "protocol".into(),
            conditions: MeasurementReportConditions {
                question: "Synthetic question".into(),
                provider: "provider".into(),
                model: "model".into(),
                surface: "consumer_web".into(),
                search_mode: "web_search".into(),
                protocol_version: "v1".into(),
                question_set_version: "synthetic.v1".into(),
                market: "generic".into(),
                language: "en".into(),
                sample_ordinal: 0,
            },
            recommendations: None,
            mentions: None,
            named_entities: None,
            search_queries: vec![],
            question_binding: None,
            scheduled_at: observed,
            original_status: "unknown".into(),
            observed_live: false,
            observation: Some(EffectiveObservation {
                raw_answer: "Saved answer".into(),
                citations: vec![],
                observed_at: observed,
                received_at: observed,
                provenance: Some(SavedAnalysisProvenance {
                    revision_id: Uuid::new_v4(),
                    source: ObservationAnalysisSource::AttemptEvidence { evidence_index: 0 },
                    source_sha256: "a".repeat(64),
                    observed_at: observed,
                    analyzed_at: now,
                    actual_model: "parser".into(),
                    config_revision: None,
                    prompt_version: "v1".into(),
                    parser_version: "v1".into(),
                }),
            }),
        };
        let accepted =
            preview_measurement_period(&scope, &window, None, vec![sample.clone()], now).unwrap();
        assert_eq!(accepted.coverage.planned, 1);
        assert_eq!(accepted.coverage.counts["unknown"], 1);
        assert_eq!(accepted.coverage.grounded_saved_analysis, 1);
        assert_eq!(accepted.coverage.observed_live, 0);
        sample
            .observation
            .as_mut()
            .unwrap()
            .provenance
            .as_mut()
            .unwrap()
            .analyzed_at += Duration::seconds(1);
        let late =
            preview_measurement_period(&scope, &window, None, vec![sample.clone()], now).unwrap();
        assert_eq!(late.coverage.grounded_saved_analysis, 0);
        assert!(late.samples[0].observation.is_none());
        sample.observation.as_mut().unwrap().provenance = None;
        assert!(
            preview_measurement_period(&scope, &window, None, vec![sample.clone()], now)
                .unwrap()
                .samples[0]
                .observation
                .is_none()
        );
        assert!(
            preview_measurement_period(
                &scope,
                &window,
                None,
                vec![sample.clone(), sample.clone()],
                now
            )
            .is_err()
        );
        let first = freeze_measurement_period(&scope, accepted, 1, None).unwrap();
        sample.target_id = Uuid::new_v4();
        let changed = freeze_measurement_period(
            &scope,
            preview_measurement_period(
                &scope,
                &window,
                None,
                vec![sample],
                now + Duration::seconds(1),
            )
            .unwrap(),
            2,
            Some(first.report_id),
        )
        .unwrap();
        assert!(validate_measurement_period_correction(&[first], &changed).is_err());
    }
}
