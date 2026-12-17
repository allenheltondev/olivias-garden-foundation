use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use uuid::Uuid;

#[derive(Deserialize)]
pub(super) struct Plan {
    pub id: String,
    pub milestones: Vec<Milestone>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Milestone {
    pub id: String,
    depends_on: Vec<String>,
    pub objectives: Vec<Objective>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Objective {
    pub id: String,
    captures: Vec<String>,
    quick_replies: Vec<Reply>,
}
#[derive(Deserialize)]
struct Reply {
    label: String,
    action: Option<String>,
    value: Option<String>,
}

#[derive(Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Update {
    pub request_id: Uuid,
    pub expected_revision: u64,
    pub confirmed: bool,
    pub status: String,
    #[serde(default)]
    pub captured: BTreeMap<String, Value>,
}
#[derive(Serialize, Deserialize, Debug, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct ObjectiveState {
    pub status: String,
    pub captured: BTreeMap<String, Value>,
    since: Option<String>,
    observed_at: Option<String>,
}
#[derive(Serialize, Deserialize, Debug, Default, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct MilestoneState {
    pub met: bool,
    since: Option<String>,
    observed_at: Option<String>,
}
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Progress {
    schema_version: u8,
    pub plan_id: String,
    persona_id: Option<String>,
    pub revision: u64,
    pub completed: bool,
    pub milestones: BTreeMap<String, MilestoneState>,
    pub objectives: BTreeMap<String, ObjectiveState>,
}

pub(super) type Invalid = (u16, &'static str);
impl Plan {
    pub fn load() -> Result<Self, serde_json::Error> {
        serde_json::from_str(include_str!("../../../../guidance/plans/first-garden.json"))
    }
    pub fn objective(&self, id: &str) -> Option<(&Milestone, &Objective)> {
        self.milestones
            .iter()
            .find_map(|m| m.objectives.iter().find(|o| o.id == id).map(|o| (m, o)))
    }
    pub fn initial(&self) -> Progress {
        Progress {
            schema_version: 1,
            plan_id: self.id.clone(),
            persona_id: None,
            revision: 0,
            completed: false,
            milestones: self
                .milestones
                .iter()
                .map(|m| (m.id.clone(), MilestoneState::default()))
                .collect(),
            objectives: self
                .milestones
                .iter()
                .flat_map(|m| &m.objectives)
                .map(|o| {
                    (
                        o.id.clone(),
                        ObjectiveState {
                            status: "open".into(),
                            ..Default::default()
                        },
                    )
                })
                .collect(),
        }
    }
}

fn date(value: &Value) -> Option<NaiveDate> {
    let text = value.as_str()?;
    let parsed = NaiveDate::parse_from_str(text, "%Y-%m-%d").ok()?;
    (parsed.to_string() == text && text.len() == 10).then_some(parsed)
}

impl Progress {
    fn answer(&self, id: &str, field: &str) -> Option<&str> {
        let state = self.objectives.get(id)?;
        if state.status != "done" {
            return None;
        }
        state.captured.get(field)?.as_str()
    }
    fn valid_window(&self, value: &Value) -> bool {
        let Some(start) = date(&value["start"]) else {
            return false;
        };
        value.as_object().is_some_and(|map| {
            map.keys()
                .all(|k| matches!(k.as_str(), "crop" | "method" | "start" | "end"))
        }) && value["crop"]
            .as_str()
            .is_some_and(|crop| Some(crop) == self.answer("choose-crop", "crop"))
            && value["method"]
                .as_str()
                .is_some_and(|method| Some(method) == self.answer("choose-method", "startMethod"))
            && value
                .get("end")
                .map_or(true, |end| date(end).is_some_and(|d| d >= start))
    }
    // Mirror the host rules in guidance/first-garden.mjs. Only declared
    // fields and positive chip values qualify for constrained objectives.
    fn valid(&self, o: &Objective, captured: &BTreeMap<String, Value>) -> bool {
        let Some(value) = o.captures.first().and_then(|name| captured.get(name)) else {
            return false;
        };
        if captured.len() != 1 {
            return false;
        }
        if o.id == "check-timing" {
            return self.valid_window(value);
        }
        let Some(text) = value.as_str() else {
            return false;
        };
        if text.trim().is_empty() || text.len() > 256 || text.chars().any(char::is_control) {
            return false;
        }
        if o.id == "plant-crop" {
            return matches!(
                (self.answer("choose-method", "startMethod"), text),
                (Some("direct-sow"), "direct-sow")
                    | (Some("indoor-sow" | "transplant"), "transplant")
            );
        }
        if o.id == "check-moisture" && self.objectives["plant-crop"].status != "done" {
            return false;
        }
        let mut choices = o
            .quick_replies
            .iter()
            .filter(|r| r.action.as_deref() == Some("propose"))
            .peekable();
        if choices.peek().is_some() {
            return choices.any(|r| r.value.as_deref() == Some(text));
        }
        !o.quick_replies
            .iter()
            .any(|r| r.action.is_some() && r.label.eq_ignore_ascii_case(text.trim()))
    }
    fn available(&self, m: &Milestone) -> bool {
        m.depends_on.iter().all(|id| self.milestones[id].met)
    }

    pub fn apply(
        &mut self,
        plan: &Plan,
        id: &str,
        update: &Update,
        at: &str,
    ) -> Result<Vec<Value>, Invalid> {
        let (milestone, objective) = plan.objective(id).ok_or((404, "Unknown objective"))?;
        if self.revision != update.expected_revision {
            return Err((409, "Progress changed. Reload the plan."));
        }
        if !self.available(milestone) {
            return Err((409, "Complete the earlier milestones first."));
        }
        let done = update.status == "done";
        if done && !self.valid(objective, &update.captured) {
            return Err((400, "Invalid or incomplete objective capture"));
        }
        if !done && !update.captured.is_empty() {
            return Err((
                400,
                "Skipped or inapplicable objectives cannot include captures",
            ));
        }
        let previous = &self.objectives[id];
        if previous.status == update.status && previous.captured == update.captured {
            return Ok(vec![]);
        }
        let mut events = vec![];
        if done && previous.status != "done" {
            events.push(json!({"type":"guidance.objective.completed","objectiveId":id,"milestoneId":milestone.id}));
        }
        self.revision += 1;
        self.objectives.insert(
            id.into(),
            ObjectiveState {
                status: update.status.clone(),
                captured: update.captured.clone(),
                since: Some(at.into()),
                observed_at: Some(at.into()),
            },
        );
        // Re-evaluate in plan order. A changed crop or method invalidates old
        // dates. Losing a prerequisite also clears completed downstream work.
        for m in &plan.milestones {
            let available = self.available(m);
            let mut met = available;
            for o in &m.objectives {
                let state = &self.objectives[&o.id];
                if state.status != "done" {
                    met = false;
                } else if !available || !self.valid(o, &state.captured) {
                    self.objectives.insert(
                        o.id.clone(),
                        ObjectiveState {
                            status: "open".into(),
                            since: Some(at.into()),
                            observed_at: Some(at.into()),
                            ..Default::default()
                        },
                    );
                    met = false;
                }
            }
            if met != self.milestones[&m.id].met {
                self.milestones.insert(
                    m.id.clone(),
                    MilestoneState {
                        met,
                        since: Some(at.into()),
                        observed_at: Some(at.into()),
                    },
                );
                if met {
                    events.push(json!({"type":"guidance.milestone.reached","milestoneId":m.id}));
                }
            }
        }
        let complete = self.milestones.values().all(|m| m.met);
        if complete && !self.completed {
            events.push(json!({"type":"guidance.plan.completed"}));
        }
        self.completed = complete;
        Ok(events)
    }
}
