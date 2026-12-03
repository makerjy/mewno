use crate::store::{err, Result, Store};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Lecture {
    pub title: String,
    pub duration: Option<f64>,
    pub deadline: Option<f64>,
    pub silence: Option<f64>,
    pub channel: String,
    pub warn: bool,
    pub saved: bool,
    pub transcribed: bool,
    pub errors: bool,
    pub reason: Option<String>,
}

pub fn title(input: &str) -> Result<String> {
    let name = input.trim();
    if name.chars().count() > 160 || name.chars().any(char::is_control) {
        return Err("녹음 이름은 줄바꿈 없이 160자까지 입력해 주세요.".into());
    }
    Ok(name.to_owned())
}
impl Lecture {
    pub fn prepare(&mut self, store: &Store) -> Result<()> {
        self.title = title(&self.title)?;
        if self.title.is_empty() {
            self.title = store
                .db()?
                .query_row(
                    "SELECT strftime('녹음_%Y-%m-%d_%H-%M','now','localtime')",
                    [],
                    |r| r.get(0),
                )
                .map_err(err)?;
        }
        if self.duration.is_some() && self.deadline.is_some()
            || [self.duration, self.deadline, self.silence]
                .into_iter()
                .flatten()
                .any(|n| !n.is_finite() || n <= 0.)
            || !matches!(self.channel.as_str(), "" | "all" | "mic" | "system")
        {
            return Err("종료 조건을 확인해 주세요.".into());
        }
        self.reason = None;
        Ok(())
    }
    pub fn read(folder: &Path) -> Option<Self> {
        serde_json::from_slice(&std::fs::read(folder.join("session.json")).ok()?).ok()
    }
}
pub fn export_name(name: &str, extension: &str) -> String {
    let base: String = name
        .trim_end_matches(".wav")
        .chars()
        .take(70)
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    format!("{}.{}", base.trim_matches('.'), extension)
}
