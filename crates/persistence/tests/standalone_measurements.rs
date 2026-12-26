//! Requires a disposable database; no external account or measurement is used.
use chrono::{Duration, Utc};
use geo_domain::{
    AgentRepository, AppendMessage, ChannelJobRepository, ChannelTarget, ChannelTargetInput,
    CreateConversation, FrozenQuestionBinding, MeasurementRunReceipt, QuestionPurpose,
    QuestionReference, RuntimeCapability, StandaloneMeasurementPlan, TenantScope,
};
use geo_persistence::{Database, DatabaseConfig, PgAgentRepository, PgChannelJobRepository};
use uuid::Uuid;

#[tokio::test]
#[ignore = "requires a disposable PostgreSQL database in GEO_TEST_DATABASE_URL"]
async fn standalone_measurement_draft_concurrency_restart_and_owner_constraints() {
    let url = std::env::var("GEO_TEST_DATABASE_URL").expect("disposable database URL");
    let database = Database::connect_and_migrate(&DatabaseConfig::from_url(url).unwrap())
        .await
        .unwrap();
    let operator = Uuid::new_v4();
    let tenant = Uuid::new_v4();
    let project = Uuid::new_v4();
    sqlx::query("INSERT INTO operators(operator_id,slug,display_name) VALUES($1,$2,'Test')")
        .bind(operator)
        .bind(format!("measurement-{operator}"))
        .execute(database.pool())
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO tenants(tenant_id,operator_id,slug,display_name) VALUES($1,$2,$3,'Test')",
    )
    .bind(tenant)
    .bind(operator)
    .bind(format!("measurement-{tenant}"))
    .execute(database.pool())
    .await
    .unwrap();
    sqlx::query("INSERT INTO projects(project_id,operator_id,tenant_id,slug,display_name) VALUES($1,$2,$3,$4,'Test')")
        .bind(project).bind(operator).bind(tenant).bind(format!("measurement-{project}")).execute(database.pool()).await.unwrap();
    let scope = TenantScope::new(operator.into(), tenant.into(), Some(project.into()));
    let now = Utc::now();
    let plan = StandaloneMeasurementPlan {
        plan_id: Uuid::new_v4(),
        project_id: project.into(),
        title: "General topic".into(),
        input_hash: "frozen".into(),
        revision: 1,
        created_at: now,
        targets: vec![ChannelTarget {
            target_id: Uuid::new_v4(),
            input: ChannelTargetInput::Measure {
                account_id: Uuid::new_v4(),
                provider: "fixture".into(),
                model: "fixed".into(),
                surface: "consumer_web".into(),
                search_mode: "web_search".into(),
                protocol_version: "v1".into(),
                question_set_version: "ad-hoc".into(),
                question: "How are eclipses predicted?".into(),
                market: "global".into(),
                language: "en".into(),
                scheduled_at: now,
                sample_ordinal: 0,
                question_binding: None,
            },
        }],
    };
    let repo = PgChannelJobRepository::from_database(&database);
    let agent = PgAgentRepository::from_database(&database);
    let conversation = agent
        .create_conversation(&scope, None, CreateConversation::default())
        .await
        .unwrap();
    let turn = agent
        .append_message(
            &scope,
            conversation.id,
            AppendMessage {
                content: "Measure the question".into(),
                attachments: vec![],
                metadata: serde_json::Value::Null,
            },
            "turn".into(),
            "request".into(),
            RuntimeCapability::available("test", None),
        )
        .await
        .unwrap();
    let run = turn.run.id;
    agent.begin_run(&scope, run).await.unwrap().unwrap();
    let mut concurrent = plan.clone();
    concurrent.plan_id = Uuid::new_v4();
    concurrent.targets[0].target_id = Uuid::new_v4();
    let (a, b) = tokio::join!(
        repo.accept_measurement_plan(&scope, "key", "request", plan, Some(run)),
        repo.accept_measurement_plan(&scope, "key", "request", concurrent, Some(run))
    );
    let saved = a.unwrap();
    assert_eq!(saved, b.unwrap());
    assert!(
        repo.create_measurement_plan(&scope, "key", "different", saved.clone())
            .await
            .is_err()
    );
    agent.cancel_turn(&scope, turn.turn.id).await.unwrap();
    let restarted = PgChannelJobRepository::from_database(&database);
    assert_eq!(
        restarted
            .measurement_receipts(&scope, &[run])
            .await
            .unwrap(),
        vec![MeasurementRunReceipt {
            run_id: run,
            plan_id: saved.plan_id,
            target_id: saved.targets[0].target_id
        }]
    );
    let unrelated = TenantScope::new(operator.into(), tenant.into(), Some(Uuid::new_v4().into()));
    assert!(
        restarted
            .measurement_receipts(&unrelated, &[run])
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        restarted
            .replay_measurement_plan(&scope, "key", "request")
            .await
            .unwrap(),
        Some(saved.clone())
    );
    assert_eq!(
        restarted
            .list_measurement_plans(&scope, None, 10)
            .await
            .unwrap(),
        vec![saved.clone()]
    );
    assert!(
        restarted
            .list_measurement_plans(&scope, Some(saved.plan_id), 10)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(
        restarted
            .list_optimization_measurement_plans(&scope, None, 2)
            .await
            .unwrap()
            .is_empty()
    );
    let base = Uuid::new_v4().as_u128() & !0xff;
    let version = Uuid::new_v4();
    let mut eligible_ids = Vec::new();
    for (offset, purpose) in [
        (1, Some(QuestionPurpose::FrozenEvaluation)),
        (2, None),
        (3, Some(QuestionPurpose::Optimization)),
        (4, Some(QuestionPurpose::FrozenEvaluation)),
        (5, None),
        (6, Some(QuestionPurpose::Optimization)),
    ] {
        let mut candidate = saved.clone();
        candidate.plan_id = Uuid::from_u128(base + offset);
        candidate.input_hash = candidate.plan_id.to_string();
        candidate.targets[0].target_id = Uuid::new_v4();
        if let ChannelTargetInput::Measure {
            question_set_version,
            question_binding,
            ..
        } = &mut candidate.targets[0].input
        {
            *question_set_version = version.to_string();
            *question_binding = purpose.map(|purpose| FrozenQuestionBinding {
                reference: QuestionReference {
                    question_set_id: Uuid::new_v4(),
                    question_set_version_id: version,
                    question_id: Uuid::new_v4(),
                    question_revision_id: Uuid::new_v4(),
                },
                purpose,
                split_policy_version: "synthetic_v1".into(),
            });
        }
        if purpose == Some(QuestionPurpose::Optimization) {
            eligible_ids.push(candidate.plan_id);
        }
        restarted
            .create_measurement_plan(
                &scope,
                &candidate.plan_id.to_string(),
                &candidate.plan_id.to_string(),
                candidate,
            )
            .await
            .unwrap();
    }
    assert_eq!(
        restarted
            .list_optimization_measurement_plans(&scope, None, 1)
            .await
            .unwrap()
            .into_iter()
            .map(|plan| plan.plan_id)
            .collect::<Vec<_>>(),
        eligible_ids[1..]
    );
    assert_eq!(
        restarted
            .list_optimization_measurement_plans(&scope, Some(eligible_ids[1]), 1)
            .await
            .unwrap()
            .into_iter()
            .map(|plan| plan.plan_id)
            .collect::<Vec<_>>(),
        eligible_ids[..1]
    );
    for invalid in [Uuid::from_u128(base), saved.plan_id] {
        assert_eq!(
            restarted
                .list_optimization_measurement_plans(&scope, Some(invalid), 1)
                .await
                .unwrap_err()
                .code,
            geo_domain::ErrorCode::InvalidRequest
        );
    }
    let mut eligible = restarted
        .get_measurement_plan(&scope, eligible_ids[0])
        .await
        .unwrap()
        .unwrap();
    let newest_id = Uuid::from_u128(base);
    eligible.plan_id = newest_id;
    eligible.created_at = now + Duration::seconds(10);
    eligible.targets[0].target_id = Uuid::new_v4();
    restarted
        .create_measurement_plan(&scope, "newest", "newest", eligible.clone())
        .await
        .unwrap();
    let oldest_id = Uuid::from_u128(base + 254);
    eligible.plan_id = oldest_id;
    eligible.created_at = now - Duration::seconds(10);
    eligible.targets[0].target_id = Uuid::new_v4();
    restarted
        .create_measurement_plan(&scope, "oldest", "oldest", eligible)
        .await
        .unwrap();
    // Timestamp is authoritative even when UUIDs point in the opposite direction.
    let mut at_same_time = (1..=6)
        .map(|offset| Uuid::from_u128(base + offset))
        .chain(std::iter::once(saved.plan_id))
        .collect::<Vec<_>>();
    at_same_time.sort_unstable_by(|left, right| right.cmp(left));
    let expected_all = [vec![newest_id], at_same_time, vec![oldest_id]].concat();
    let expected_optimization = vec![newest_id, eligible_ids[1], eligible_ids[0], oldest_id];
    for (optimization, expected) in [
        (false, expected_all.as_slice()),
        (true, expected_optimization.as_slice()),
    ] {
        let mut cursor = None;
        let mut observed = Vec::new();
        loop {
            let page = if optimization {
                restarted
                    .list_optimization_measurement_plans(&scope, cursor, 2)
                    .await
                    .unwrap()
            } else {
                restarted
                    .list_measurement_plans(&scope, cursor, 2)
                    .await
                    .unwrap()
            };
            if page.is_empty() {
                break;
            }
            cursor = page.last().map(|plan| plan.plan_id);
            observed.extend(page.into_iter().map(|plan| plan.plan_id));
        }
        assert_eq!(observed, expected);
    }
    assert_eq!(
        restarted
            .list_measurement_plans(&scope, Some(Uuid::new_v4()), 1)
            .await
            .unwrap_err()
            .code,
        geo_domain::ErrorCode::InvalidRequest
    );
    assert_eq!(
        restarted
            .list_optimization_measurement_plans(&scope, Some(Uuid::from_u128(base + 4)), 1)
            .await
            .unwrap_err()
            .code,
        geo_domain::ErrorCode::InvalidRequest
    );
    let other = TenantScope::new(
        scope.operator_id,
        scope.tenant_id,
        Some(Uuid::new_v4().into()),
    );
    assert!(
        restarted
            .get_measurement_plan(&other, saved.plan_id)
            .await
            .unwrap()
            .is_none()
    );
    assert!(
        restarted
            .list_optimization_measurement_plans(&other, None, 2)
            .await
            .unwrap()
            .is_empty()
    );
    for optimization in [false, true] {
        let result = if optimization {
            restarted
                .list_optimization_measurement_plans(&other, Some(newest_id), 1)
                .await
        } else {
            restarted
                .list_measurement_plans(&other, Some(newest_id), 1)
                .await
        };
        assert_eq!(
            result.unwrap_err().code,
            geo_domain::ErrorCode::InvalidRequest
        );
    }
    assert!(
        restarted
            .cycle_inputs(&scope, saved.plan_id, now)
            .await
            .unwrap()
            .measurements
            .is_none()
    );
    let cycle_count: i64 =
        sqlx::query_scalar("SELECT count(*) FROM optimization_cycles WHERE project_id=$1")
            .bind(project)
            .fetch_one(database.pool())
            .await
            .unwrap();
    assert_eq!(cycle_count, 0);
    let target_id = saved.targets[0].target_id;
    for invalid_update in [
        "UPDATE channel_execution_targets SET cycle_id=$2 WHERE target_id=$1",
        "UPDATE channel_execution_targets SET plan_id=$2 WHERE target_id=$1",
        "UPDATE channel_execution_targets SET publication_intent_id=$2 WHERE target_id=$1",
    ] {
        assert!(
            sqlx::query(invalid_update)
                .bind(target_id)
                .bind(Uuid::new_v4())
                .execute(database.pool())
                .await
                .is_err()
        );
    }
    for invalid_update in [
        "UPDATE channel_execution_targets SET ordinal=NULL WHERE target_id=$1",
        "UPDATE channel_execution_targets SET kind='publish' WHERE target_id=$1",
        "UPDATE channel_execution_targets SET measurement_plan_id=NULL WHERE target_id=$1",
    ] {
        assert!(
            sqlx::query(invalid_update)
                .bind(target_id)
                .execute(database.pool())
                .await
                .is_err()
        );
    }
    let reservation = Uuid::new_v4();
    restarted
        .reserve_account(
            &scope,
            saved.targets[0].input.account_id(),
            reservation,
            now,
            now + chrono::Duration::seconds(30),
        )
        .await
        .unwrap();
    let attempt = Uuid::new_v4();
    restarted
        .claim_reserved(&scope, target_id, attempt, reservation, now)
        .await
        .unwrap();
    assert_eq!(
        PgChannelJobRepository::from_database(&database)
            .get_target(&scope, target_id)
            .await
            .unwrap()
            .attempts[0]
            .attempt_id,
        attempt
    );
}
