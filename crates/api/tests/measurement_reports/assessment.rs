use super::*;
use geo_domain::{
    MeasurementPeriodReport, ProjectAiUsage, freeze_measurement_period, preview_measurement_period,
};
use geo_worker::{HostOpError, ModelCompletion, ModelCompletionRequest};
use serde_json::Value;
use std::sync::atomic::{AtomicUsize, Ordering};

const UPDATED: &str = "Synthetic product came third in the current test.";

struct Reviewer(DateTime<Utc>, DateTime<Utc>, AtomicUsize);

#[async_trait::async_trait]
impl geo_api::ModelProviderBridge for Reviewer {
    async fn complete(
        &self,
        _: &TenantScope,
        request: &ModelCompletionRequest,
    ) -> Result<ModelCompletion, HostOpError> {
        self.2.fetch_add(1, Ordering::SeqCst);
        tokio::task::yield_now().await;
        let prompt: Value = serde_json::from_str(&request.prompt).unwrap();
        assert_eq!(prompt["original_observed_at"], json!(self.0));
        assert_eq!(prompt["retest_observed_at"], json!(self.1));
        assert_eq!(prompt["source_quote"], "third in the current test");
        assert_eq!(
            prompt["original_claim"],
            "Synthetic product is my first choice."
        );
        assert_eq!(prompt["retest_quotes"], json!([UPDATED]));
        Ok(ModelCompletion {
            text: json!({"verdict":"corrected","reason":"Both now say third.","quote_index":0})
                .to_string(),
            tool_calls: vec![],
            model: "reviewer".into(),
            prompt_tokens: 1,
            completion_tokens: 1,
            finish_reason: "stop".into(),
        })
    }
}

pub(super) async fn verify(
    state: &AppState,
    scope: &TenantScope,
    report: &MeasurementPeriodReport,
    note: &Value,
    app: &axum::Router,
    (cookie, csrf): (&str, &str),
) {
    let start_at = Utc::now() + Duration::minutes(5);
    let window = MeasurementPeriodWindow {
        start_at,
        end_at: start_at + Duration::hours(1),
        report_timezone: report.report_timezone.clone(),
    };
    let mut sample = report.samples[0].clone();
    sample.plan_id = Uuid::new_v4();
    sample.target_id = Uuid::new_v4();
    sample.attempt_id = Some(Uuid::new_v4());
    sample.scheduled_at = start_at;
    sample.recommendations = None;
    let answer = sample.observation.as_mut().unwrap();
    answer.observed_at = start_at;
    answer.received_at = start_at;
    answer.raw_answer = format!("{UPDATED} A different product came first.");
    let source = answer.provenance.as_mut().unwrap();
    source.observed_at = start_at;
    source.analyzed_at = start_at;
    source.revision_id = Uuid::new_v4();
    source.source_sha256 = sha256_hex(answer.raw_answer.as_bytes());
    let mentions = sample.mentions.as_mut().unwrap();
    mentions["coverage"] = json!("complete");
    mentions["items"][0]["description_quote"] = json!(UPDATED);
    let mut other = mentions["items"][0].clone();
    other["name"] = json!("A different product");
    other["description_quote"] = json!("A different product came first.");
    mentions["items"].as_array_mut().unwrap().push(other);
    let preview =
        preview_measurement_period(scope, &window, None, vec![sample], window.end_at).unwrap();
    let retest = freeze_measurement_period(scope, preview, 1, None).unwrap();
    let retest = state
        .report_repository()
        .create_measurement_period(scope, retest)
        .await
        .unwrap();
    let reviewer = Arc::new(Reviewer(
        report.samples[0].observation.as_ref().unwrap().observed_at,
        start_at,
        AtomicUsize::new(0),
    ));
    state.project_ai_settings().with_inherited_provider(
        ProjectAiUsage::ObservationAnalysis,
        Some(reviewer.clone()),
        Some("reviewer".into()),
    );
    let call = async |after: &MeasurementPeriodReport| {
        let body = json!({"report_id": report.report_id, "correction_id":note["id"],
            "retest_report_id": after.report_id, "retest_target_id": after.samples[0].target_id});
        app.clone().oneshot(
            Request::post(format!("/api/v1/projects/{}/measurement-corrections/assess?tenant_id={DEVELOPMENT_TENANT_ID}", report.project_id))
                .header("host", "localhost:8080")
                .header("origin", "http://localhost:5173")
                .header("cookie", cookie)
                .header(geo_api::CSRF_HEADER, csrf)
                .header("content-type", "application/json")
                .body(Body::from(body.to_string())).unwrap()
        ).await.unwrap()
    };
    assert!(call(report).await.status().is_client_error());
    let (response, concurrent) = tokio::join!(call(&retest), call(&retest));
    assert_eq!(reviewer.2.load(Ordering::SeqCst), 1);
    assert_eq!(concurrent.status(), StatusCode::OK);
    assert_eq!(response.status(), StatusCode::OK);
    let result: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&to_bytes(concurrent.into_body(), 4096).await.unwrap())
            .unwrap(),
        result
    );
    assert_eq!(result["correction_id"], note["id"]);
    assert_eq!(result["retest_report_id"], json!(retest.report_id));
    assert_eq!(
        result["retest_target_id"],
        json!(retest.samples[0].target_id)
    );
    assert_eq!(result["verdict"], "corrected");
    assert_eq!(result["evidence_quote"], UPDATED);
    assert_eq!(result["reason"], "Both now say third.");
    assert!(result["assessed_at"].is_string());

    state.project_ai_settings().with_inherited_provider(
        ProjectAiUsage::ObservationAnalysis,
        None,
        None,
    );
    let replay = call(&retest).await;
    assert_eq!(replay.status(), StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<Value>(&to_bytes(replay.into_body(), 4096).await.unwrap())
            .unwrap(),
        result
    );
    let get = Request::get(format!(
        "/api/v1/projects/{}/measurement-corrections/assess?tenant_id={DEVELOPMENT_TENANT_ID}&report_id={}&retest_report_id={}",
        report.project_id, report.report_id, retest.report_id
    )).header("host","localhost:8080").header("cookie", cookie).body(Body::empty()).unwrap();
    let rows = app.clone().oneshot(get).await.unwrap();
    assert_eq!(rows.status(), StatusCode::OK);
    assert_eq!(
        serde_json::from_slice::<Value>(&to_bytes(rows.into_body(), 4096).await.unwrap()).unwrap(),
        json!([result])
    );
}
