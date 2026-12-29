use chrono::{DateTime, Duration};
use geo_domain::*;
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[tokio::test]
async fn memory_window_lookup_isolates_scope_question_set_and_all_window_fields() {
    let (scope, window, _) = fixture();
    let repository = MemoryReportRepository::new();
    let selected = MeasurementReportQuestionSet {
        question_set_id: Uuid::new_v4(),
        question_set_version_id: Uuid::new_v4(),
    };
    let next_version = MeasurementReportQuestionSet {
        question_set_version_id: Uuid::new_v4(),
        ..selected.clone()
    };
    let other_set = MeasurementReportQuestionSet {
        question_set_id: Uuid::new_v4(),
        ..selected.clone()
    };
    let mut expected = None;
    for question_set in [
        None,
        Some(selected.clone()),
        Some(next_version.clone()),
        Some(other_set),
    ] {
        for candidate in [
            window.clone(),
            MeasurementPeriodWindow {
                start_at: window.start_at + Duration::seconds(1),
                ..window.clone()
            },
            MeasurementPeriodWindow {
                end_at: window.end_at - Duration::seconds(1),
                ..window.clone()
            },
            MeasurementPeriodWindow {
                report_timezone: "Etc/UTC".into(),
                ..window.clone()
            },
        ] {
            let report = freeze_measurement_period(
                &scope,
                preview_measurement_period(
                    &scope,
                    &candidate,
                    question_set.clone(),
                    vec![],
                    window.end_at,
                )
                .unwrap(),
                1,
                None,
            )
            .unwrap();
            let report = repository
                .create_measurement_period(&scope, report)
                .await
                .unwrap();
            assert_eq!(
                repository
                    .list_measurement_periods_in_window(&scope, question_set.clone(), &candidate)
                    .await
                    .unwrap(),
                vec![report.clone()]
            );
            if question_set.as_ref() == Some(&selected) && candidate == window {
                expected = Some(report);
            }
        }
    }
    let first = expected.unwrap();
    let correction = freeze_measurement_period(
        &scope,
        preview_measurement_period(
            &scope,
            &window,
            Some(selected.clone()),
            vec![],
            window.end_at,
        )
        .unwrap(),
        2,
        Some(first.report_id),
    )
    .unwrap();
    let correction = repository
        .create_measurement_period(&scope, correction.clone())
        .await
        .unwrap();
    assert_eq!(
        repository
            .create_measurement_period(&scope, correction.clone())
            .await
            .unwrap(),
        correction
    );
    assert_eq!(
        repository
            .list_measurement_periods_in_window(&scope, Some(selected.clone()), &window)
            .await
            .unwrap(),
        vec![first, correction]
    );
    for other in [
        TenantScope::new(Uuid::new_v4().into(), scope.tenant_id, scope.project_id),
        TenantScope::new(scope.operator_id, Uuid::new_v4().into(), scope.project_id),
        TenantScope::new(
            scope.operator_id,
            scope.tenant_id,
            Some(Uuid::new_v4().into()),
        ),
    ] {
        assert!(
            repository
                .list_measurement_periods_in_window(&other, Some(selected.clone()), &window)
                .await
                .unwrap()
                .is_empty()
        );
    }
    let no_project = TenantScope::new(scope.operator_id, scope.tenant_id, None);
    assert_eq!(
        repository
            .list_measurement_periods_in_window(&no_project, Some(selected), &window)
            .await
            .unwrap_err()
            .code,
        ErrorCode::Forbidden
    );
}

fn fixture() -> (
    TenantScope,
    MeasurementPeriodWindow,
    MeasurementPeriodSample,
) {
    let cutoff = DateTime::from_timestamp(1_700_000_000, 123_456_789).unwrap();
    let observed_at = cutoff - Duration::hours(1);
    (
        TenantScope::new(
            Uuid::new_v4().into(),
            Uuid::new_v4().into(),
            Some(Uuid::new_v4().into()),
        ),
        MeasurementPeriodWindow {
            start_at: cutoff - Duration::days(7),
            end_at: cutoff,
            report_timezone: "UTC".into(),
        },
        MeasurementPeriodSample {
            plan_id: Uuid::new_v4(),
            target_id: Uuid::new_v4(),
            attempt_id: Some(Uuid::new_v4()),
            comparison_key: "synthetic-protocol".into(),
            conditions: geo_domain::MeasurementReportConditions {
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
            recommendations: Some(
                serde_json::json!({"version":"geo.recommendations.v2","status":"verified","items":[{"name":"Synthetic product","brand_attribution":null,"rank":1}]}),
            ),
            named_entities: Some(vec![]),
            search_queries: vec!["synthetic product details".into()],
            mentions: Some(serde_json::json!({
                "version":"geo.mentions.v1","status":"verified","coverage":"partial","items":[]
            })),
            question_binding: None,
            scheduled_at: observed_at,
            original_status: "unknown".into(),
            observed_live: false,
            observation: Some(EffectiveObservation {
                raw_answer: "Synthetic saved answer".into(),
                citations: vec![],
                observed_at,
                received_at: cutoff,
                provenance: Some(SavedAnalysisProvenance {
                    revision_id: Uuid::new_v4(),
                    source: ObservationAnalysisSource::AttemptEvidence { evidence_index: 0 },
                    source_sha256: "a".repeat(64),
                    observed_at,
                    analyzed_at: cutoff,
                    actual_model: "synthetic-parser".into(),
                    config_revision: None,
                    prompt_version: "v1".into(),
                    parser_version: "v1".into(),
                }),
            }),
        },
    )
}

#[test]
fn delayed_generation_uses_cutoff_without_mutating_evidence_or_frozen_reports() {
    let (scope, window, sample) = fixture();
    let cutoff = window.end_at;
    let generated_at = cutoff + Duration::hours(2);
    let preview = preview_measurement_period_at_cutoff(
        &scope,
        &window,
        None,
        vec![sample.clone()],
        None,
        cutoff,
        generated_at,
    )
    .unwrap();
    assert_eq!(preview.samples, vec![sample.clone()]);
    assert_eq!(preview.evidence_as_of, cutoff);
    assert_eq!(preview.generated_at, generated_at);
    let first = freeze_measurement_period(&scope, preview, 1, None).unwrap();
    let frozen_bytes = serde_json::to_vec(&first).unwrap();
    for late_receipt in [true, false] {
        let mut late = sample.clone();
        let observation = late.observation.as_mut().unwrap();
        if late_receipt {
            observation.received_at = cutoff + Duration::nanoseconds(1);
        } else {
            observation.provenance.as_mut().unwrap().analyzed_at =
                cutoff + Duration::nanoseconds(1);
        }
        let late_bytes = serde_json::to_vec(&late).unwrap();
        let projection = preview_measurement_period_at_cutoff(
            &scope,
            &window,
            None,
            vec![late.clone()],
            None,
            cutoff,
            generated_at,
        )
        .unwrap();
        assert!(projection.samples[0].observation.is_none());
        assert!(projection.samples[0].recommendations.is_none());
        assert!(projection.samples[0].mentions.is_none());
        assert!(projection.samples[0].search_queries.is_empty());
        assert!(projection.samples[0].named_entities.is_none());
        assert_eq!(projection.samples[0].original_status, "unknown");
        assert_eq!(projection.coverage.planned, 1);
        assert_eq!(projection.coverage.grounded_saved_analysis, 0);
        assert_eq!(serde_json::to_vec(&late).unwrap(), late_bytes);
    }
    assert_eq!(serde_json::to_vec(&first).unwrap(), frozen_bytes);
}

#[test]
fn mentions_and_search_queries_are_hashed_independently_and_require_provenance() {
    let (scope, window, mut sample) = fixture();
    let preview =
        |row| preview_measurement_period(&scope, &window, None, vec![row], window.end_at).unwrap();
    sample.recommendations = None;
    let grounded = preview(sample.clone());
    assert_eq!(grounded.samples[0].mentions, sample.mentions);
    assert_eq!(grounded.samples[0].search_queries, sample.search_queries);
    assert_eq!(grounded.samples[0].named_entities, Some(vec![]));
    let mut no_queries = sample.clone();
    no_queries.search_queries.clear();
    assert_ne!(preview(no_queries).input_hash, grounded.input_hash);

    let mut absent = sample.clone();
    absent.mentions = None;
    let encoded = serde_json::to_value(&absent).unwrap();
    assert!(encoded.get("mentions").is_none());
    let restored: MeasurementPeriodSample = serde_json::from_value(encoded).unwrap();
    assert_eq!(restored, absent);
    assert_ne!(preview(restored).input_hash, grounded.input_hash);

    sample.original_status = "observed".into();
    sample.observed_live = true;
    sample.observation.as_mut().unwrap().provenance = None;
    let live = preview(sample);
    assert!(live.samples[0].observation.is_some());
    assert!(live.samples[0].mentions.is_none());
    assert!(live.samples[0].search_queries.is_empty());
    assert!(live.samples[0].named_entities.is_none());
}

#[test]
fn preview_entry_points_use_current_hash_tuple_and_stable_report_id() {
    let (scope, window, sample) = fixture();
    let cutoff = window.end_at;
    let ai_only =
        preview_measurement_period(&scope, &window, None, vec![sample.clone()], cutoff).unwrap();
    for search in [None, Some(vec![])] {
        let wrapped = preview_measurement_period_with_search(
            &scope,
            &window,
            None,
            vec![sample.clone()],
            search.clone(),
            cutoff,
        )
        .unwrap();
        let explicit = preview_measurement_period_at_cutoff(
            &scope,
            &window,
            None,
            vec![sample.clone()],
            search.clone(),
            cutoff,
            cutoff,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_vec(&wrapped).unwrap(),
            serde_json::to_vec(&explicit).unwrap()
        );
        assert_eq!(explicit.search.is_some(), search.is_some());
        if explicit.search.is_none() {
            assert_eq!(ai_only, explicit);
            assert!(
                serde_json::to_value(&explicit)
                    .unwrap()
                    .get("search")
                    .is_none()
            );
        }
        let tuple_bytes = serde_json::to_vec(&(
            &window,
            &explicit.question_set,
            &explicit.samples,
            &explicit.search,
        ))
        .unwrap();
        assert_eq!(
            explicit.input_hash,
            hex::encode(Sha256::digest(tuple_bytes))
        );
        let delayed = preview_measurement_period_at_cutoff(
            &scope,
            &window,
            None,
            vec![sample.clone()],
            search,
            cutoff,
            cutoff + Duration::days(2),
        )
        .unwrap();
        assert_eq!(delayed.input_hash, explicit.input_hash);
        let first = freeze_measurement_period(&scope, explicit, 1, None).unwrap();
        let later = freeze_measurement_period(&scope, delayed, 1, None).unwrap();
        assert_eq!(first.report_id, later.report_id);
        let digest = Sha256::digest(
            serde_json::to_vec(&(
                "measurement-period-v1",
                scope.operator_id,
                scope.tenant_id,
                first.project_id,
                &first.question_set,
                window.start_at,
                window.end_at,
                &window.report_timezone,
                1u32,
            ))
            .unwrap(),
        );
        let mut bytes = [0u8; 16];
        bytes.copy_from_slice(&digest[..16]);
        bytes[6] = (bytes[6] & 0x0f) | 0x50;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        assert_eq!(first.report_id, Uuid::from_bytes(bytes));
    }
}

#[test]
fn preview_freeze_and_correction_reject_invalid_clocks() {
    let (scope, window, sample) = fixture();
    let cutoff = window.end_at;
    let generated_at = cutoff + Duration::hours(1);
    let preview = preview_measurement_period_at_cutoff(
        &scope,
        &window,
        None,
        vec![sample.clone()],
        None,
        cutoff,
        generated_at,
    )
    .unwrap();
    let first = freeze_measurement_period(&scope, preview.clone(), 1, None).unwrap();
    validate_measurement_period_correction(&[], &first).unwrap();
    for invalid_cutoff in [
        cutoff - Duration::nanoseconds(1),
        generated_at + Duration::nanoseconds(1),
    ] {
        assert!(
            preview_measurement_period_at_cutoff(
                &scope,
                &window,
                None,
                vec![sample.clone()],
                None,
                invalid_cutoff,
                generated_at,
            )
            .is_err()
        );
        let mut invalid_preview = preview.clone();
        invalid_preview.evidence_as_of = invalid_cutoff;
        assert!(freeze_measurement_period(&scope, invalid_preview, 1, None).is_err());
        let mut invalid_report = first.clone();
        invalid_report.evidence_as_of = invalid_cutoff;
        assert!(validate_measurement_period_correction(&[], &invalid_report).is_err());
    }
}

#[test]
fn corrections_require_monotonic_cutoff_and_frozen_sample_identity() {
    let (scope, window, sample) = fixture();
    let cutoff = window.end_at + Duration::hours(1);
    let generated_at = cutoff + Duration::hours(2);
    let preview = preview_measurement_period_at_cutoff(
        &scope,
        &window,
        None,
        vec![sample.clone()],
        None,
        cutoff,
        generated_at,
    )
    .unwrap();
    let first = freeze_measurement_period(&scope, preview, 1, None).unwrap();
    let frozen = serde_json::to_vec(&first).unwrap();
    for (correction_cutoff, accepted) in [
        (cutoff - Duration::nanoseconds(1), false),
        (cutoff, true),
        (cutoff + Duration::nanoseconds(1), true),
    ] {
        let preview = preview_measurement_period_at_cutoff(
            &scope,
            &window,
            None,
            vec![sample.clone()],
            None,
            correction_cutoff,
            generated_at,
        )
        .unwrap();
        let correction =
            freeze_measurement_period(&scope, preview, 2, Some(first.report_id)).unwrap();
        assert_eq!(
            validate_measurement_period_correction(std::slice::from_ref(&first), &correction)
                .is_ok(),
            accepted
        );
        let mut changed_identity = correction;
        changed_identity.samples[0].target_id = Uuid::new_v4();
        assert!(
            validate_measurement_period_correction(std::slice::from_ref(&first), &changed_identity)
                .is_err()
        );
    }
    assert_eq!(serde_json::to_vec(&first).unwrap(), frozen);
}

#[tokio::test]
async fn question_set_versions_have_independent_immutable_report_series() {
    let (scope, window, mut sample) = fixture();
    let selected = MeasurementReportQuestionSet {
        question_set_id: Uuid::new_v4(),
        question_set_version_id: Uuid::new_v4(),
    };
    sample.question_binding = Some(FrozenQuestionBinding {
        reference: QuestionReference {
            question_set_id: selected.question_set_id,
            question_set_version_id: selected.question_set_version_id,
            question_id: Uuid::new_v4(),
            question_revision_id: Uuid::new_v4(),
        },
        purpose: QuestionPurpose::Optimization,
        split_policy_version: "synthetic.v1".into(),
    });
    let repository = MemoryReportRepository::new();
    let project_preview =
        preview_measurement_period(&scope, &window, None, vec![sample.clone()], window.end_at)
            .unwrap();
    let scoped_preview = preview_measurement_period(
        &scope,
        &window,
        Some(selected.clone()),
        vec![sample.clone()],
        window.end_at,
    )
    .unwrap();
    assert_ne!(project_preview.input_hash, scoped_preview.input_hash);
    let project_report = freeze_measurement_period(&scope, project_preview, 1, None).unwrap();
    let scoped_report = freeze_measurement_period(&scope, scoped_preview, 1, None).unwrap();
    assert_ne!(project_report.report_id, scoped_report.report_id);
    let frozen = serde_json::to_vec(&scoped_report).unwrap();
    repository
        .create_measurement_period(&scope, project_report)
        .await
        .unwrap();
    repository
        .create_measurement_period(&scope, scoped_report.clone())
        .await
        .unwrap();
    let mut changed = sample.clone();
    changed.recommendations.as_mut().unwrap()["items"][0]["rank"] = serde_json::json!(2);
    let preview = preview_measurement_period(
        &scope,
        &window,
        Some(selected.clone()),
        vec![changed],
        window.end_at,
    )
    .unwrap();
    assert_ne!(preview.input_hash, scoped_report.input_hash);
    let replay = freeze_measurement_period(&scope, preview.clone(), 1, None).unwrap();
    assert_eq!(
        repository
            .create_measurement_period(&scope, replay)
            .await
            .unwrap(),
        scoped_report
    );
    let correction =
        freeze_measurement_period(&scope, preview, 2, Some(scoped_report.report_id)).unwrap();
    let correction = repository
        .create_measurement_period(&scope, correction)
        .await
        .unwrap();
    assert_eq!(
        correction.samples[0].recommendations.as_ref().unwrap()["items"][0]["rank"],
        2
    );
    let mut other = selected.clone();
    other.question_set_version_id = Uuid::new_v4();
    assert!(
        preview_measurement_period(
            &scope,
            &window,
            Some(other.clone()),
            vec![sample.clone()],
            window.end_at
        )
        .is_err()
    );
    let mut unbound = sample.clone();
    unbound.question_binding = None;
    assert!(
        preview_measurement_period(
            &scope,
            &window,
            Some(selected.clone()),
            vec![unbound],
            window.end_at
        )
        .is_err()
    );
    sample
        .question_binding
        .as_mut()
        .unwrap()
        .reference
        .question_set_version_id = other.question_set_version_id;
    let preview = preview_measurement_period(
        &scope,
        &window,
        Some(other.clone()),
        vec![sample],
        window.end_at,
    )
    .unwrap();
    let wrong_parent =
        freeze_measurement_period(&scope, preview.clone(), 2, Some(scoped_report.report_id))
            .unwrap();
    assert!(
        repository
            .create_measurement_period(&scope, wrong_parent)
            .await
            .is_err()
    );
    let other_report = freeze_measurement_period(&scope, preview, 1, None).unwrap();
    repository
        .create_measurement_period(&scope, other_report.clone())
        .await
        .unwrap();
    assert_ne!(other_report.report_id, scoped_report.report_id);
    assert_eq!(
        repository
            .list_measurement_period_summaries(&scope, Some(selected.clone()))
            .await
            .unwrap(),
        vec![
            geo_domain::MeasurementPeriodReportSummary::from(&correction),
            geo_domain::MeasurementPeriodReportSummary::from(&scoped_report),
        ]
    );
    let mut foreign = scope.clone();
    foreign.tenant_id = Uuid::new_v4().into();
    assert!(
        repository
            .list_measurement_period_summaries(&foreign, Some(selected.clone()))
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        repository
            .list_measurement_periods(&scope, None)
            .await
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        repository
            .list_measurement_periods(&scope, Some(selected))
            .await
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        repository
            .list_measurement_periods(&scope, Some(other))
            .await
            .unwrap(),
        vec![other_report]
    );
    let mut changed_conditions = correction.clone();
    changed_conditions.revision += 1;
    changed_conditions.correction_of = Some(correction.report_id);
    changed_conditions.samples[0].conditions.model = "different-model".into();
    assert!(validate_measurement_period_correction(&[correction], &changed_conditions).is_err());
    assert_eq!(
        serde_json::to_vec(
            &repository
                .get_measurement_period(&scope, scoped_report.report_id)
                .await
                .unwrap()
        )
        .unwrap(),
        frozen
    );
}
