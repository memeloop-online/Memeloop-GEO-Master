use crate::AppError;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use url::Host;
use utoipa::ToSchema;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CitationSiteKind {
    Owned,
    Directory,
    Media,
    Community,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CitationSite {
    pub host: String,
    pub kind: CitationSiteKind,
}

pub(crate) fn normalize_sites(mut sites: Vec<CitationSite>) -> Result<Vec<CitationSite>, AppError> {
    let mut seen = HashSet::new();
    for site in &mut sites {
        let Ok(Host::Domain(host)) = Host::parse(site.host.trim()) else {
            return Err(AppError::invalid_request("expected a citation hostname"));
        };
        if !seen.insert(host.clone()) {
            return Err(AppError::invalid_request("duplicate citation hostname"));
        }
        site.host = host;
    }
    Ok(sites)
}
