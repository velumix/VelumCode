//! Read model capabilities from installed CLIs without starting an agent turn.
use crate::providers::Provider;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Write},
    process::{ChildStdin, Command, Stdio},
    sync::{mpsc, LazyLock, Mutex},
    time::{Duration, Instant},
};

const EFFORTS: &[&str] = &[
    "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
];
#[derive(Clone, Default, Deserialize, Serialize, Debug, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct RunOptions {
    pub model: String,
    pub reasoning: String,
}
impl RunOptions {
    pub fn validate(&self, provider: Provider) -> Result<(), String> {
        if self.model.len() > 200
            || self.model.starts_with('-')
            || !self
                .model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-._/:@+".contains(&b))
        {
            return Err(
                "Use a model ID containing letters, numbers, dots, dashes, underscores or slashes."
                    .into(),
            );
        }
        if !self.reasoning.is_empty()
            && (!EFFORTS.contains(&self.reasoning.as_str())
                || (provider == Provider::Antigravity
                    && !["low", "medium", "high", "xhigh", "max"].contains(&self.reasoning.as_str()))
                || (provider == Provider::Claude
                    && !["low", "medium", "high", "xhigh", "max"]
                        .contains(&self.reasoning.as_str()))
                // Savant always reasons; only low/high/max are accepted.
                || (provider == Provider::SubQ
                    && !["low", "high", "max"].contains(&self.reasoning.as_str()))
                || (provider == Provider::Bonsai
                    && !["none", "low", "medium", "xhigh"].contains(&self.reasoning.as_str()))
                // OpenCode, MiMo and SillyTavern select depth by model/backend, not by effort flag.
                || matches!(provider, Provider::OpenCode | Provider::MiMo | Provider::SillyTavern))
        {
            return Err("This provider does not support that reasoning level.".into());
        }
        if !self.reasoning.is_empty() {
            if let Some((_, catalog)) = CATALOGS.lock().unwrap().get(&provider) {
                if let Some(model) = catalog.models.iter().find(|m| m.id == self.model) {
                    if !model.efforts.contains(&self.reasoning) {
                        return Err("That reasoning level is unavailable for this model. Choose a supported level.".into());
                    }
                }
            }
        }
        Ok(())
    }
    pub fn args(&self, provider: Provider) -> Vec<String> {
        let mut args = vec![];
        if !self.model.is_empty() {
            args.extend(["--model".into(), self.model.clone()]);
        }
        if !self.reasoning.is_empty() {
            args.extend::<Vec<String>>(match provider {
                Provider::Muse => ["--reasoning-effort".into(), self.reasoning.clone()].to_vec(),
                Provider::Codex => [
                    "-c".into(),
                    // TOML literal quotes survive Windows PowerShell and .cmd shims.
                    format!("model_reasoning_effort='{}'", self.reasoning),
                ]
                .to_vec(),
                Provider::Antigravity | Provider::Claude | Provider::Bonsai => {
                    ["--effort".into(), self.reasoning.clone()].to_vec()
                }
                // Unreachable: validate() rejects OpenCode/MiMo/SillyTavern reasoning.
                Provider::OpenCode | Provider::MiMo | Provider::SillyTavern => vec![],
                Provider::SubQ => ["--effort".into(), self.reasoning.clone()].to_vec(),
            });
        }
        args
    }
}
#[derive(Clone, Serialize)]
pub struct Model {
    pub id: String,
    pub label: String,
    pub description: String,
    pub efforts: Vec<String>,
    pub default_effort: String,
    pub is_default: bool,
}
#[derive(Clone, Default, Serialize)]
pub struct Catalog {
    pub models: Vec<Model>,
    pub notice: Option<String>,
    pub defaults: RunOptions,
}
static CATALOGS: LazyLock<Mutex<HashMap<Provider, (Instant, Catalog)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

// Every discovery process is bounded and reaped, including shim descendants.
struct Process(crate::child_process::Child);
fn command_path(path: &std::path::Path) -> Command {
    let mut cmd = if path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("ps1"))
    {
        let mut cmd = Command::new("powershell");
        cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(path);
        cmd
    } else {
        Command::new(path)
    };
    cmd.current_dir(crate::pty::home_dir())
        .env("PYTHONUTF8", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}
fn command(provider: Provider) -> Result<Command, String> {
    let path = provider.resolve().ok_or_else(|| provider.missing())?;
    Ok(command_path(&path))
}
struct Rpc {
    _process: Process,
    input: ChildStdin,
    output: mpsc::Receiver<Value>,
    deadline: Instant,
}
impl Rpc {
    fn start(provider: Provider) -> Result<Self, String> {
        let mut cmd = command(provider)?;
        cmd.args(if provider == Provider::Muse {
            vec!["serve", "--no-session-log"]
        } else {
            vec!["app-server", "--stdio"]
        });
        let mut process = Process(
            crate::child_process::Child::spawn(&mut cmd)
                .map_err(|_| "Could not start model discovery.")?,
        );
        let input = process
            .0
            .stdin
            .take()
            .ok_or("Model discovery input unavailable.")?;
        let out = process
            .0
            .stdout
            .take()
            .ok_or("Model discovery output unavailable.")?;
        let (tx, output) = mpsc::channel();
        std::thread::spawn(move || {
            // Enforce a total bound as well as a line bound for unknown CLI builds.
            for line in BufReader::new(out.take(2 * 1024 * 1024))
                .lines()
                .take(2000)
                .map_while(Result::ok)
            {
                if line.len() > 1024 * 1024 {
                    break;
                }
                if let Ok(value) = serde_json::from_str(&line) {
                    if tx.send(value).is_err() {
                        break;
                    }
                }
            }
        });
        let mut rpc = Self {
            _process: process,
            input,
            output,
            deadline: Instant::now() + Duration::from_secs(20),
        };
        rpc.request(0, "initialize", json!({"clientInfo":{"name":"velum_code","title":"Velum Code","version":env!("CARGO_PKG_VERSION")}}))?;
        rpc.send(json!({"jsonrpc":"2.0", "method":"initialized", "params":{}}))?;
        Ok(rpc)
    }
    fn send(&mut self, value: Value) -> Result<(), String> {
        writeln!(self.input, "{value}")
            .and_then(|_| self.input.flush())
            .map_err(|_| "Model discovery ended unexpectedly.".into())
    }
    fn request(&mut self, id: u32, method: &str, params: Value) -> Result<Value, String> {
        self.send(json!({"jsonrpc":"2.0", "id":id,"method":method,"params":params}))?;
        loop {
            let timeout = self.deadline.saturating_duration_since(Instant::now());
            let value = self.output.recv_timeout(timeout).map_err(|_| {
                "Could not load models. Check the CLI installation and sign-in, then refresh."
            })?;
            if value["id"] == id {
                if value.get("error").is_some() {
                    return Err("This CLI could not list its models. Update or sign in to the CLI, then refresh.".into());
                }
                return Ok(value["result"].clone());
            }
        }
    }
}
fn field(value: &Value, key: &str) -> String {
    value[key]
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(1000)
        .collect()
}
fn parse_rpc_models(provider: Provider, value: &Value) -> Vec<Model> {
    let key = if provider == Provider::Muse {
        "models"
    } else {
        "data"
    };
    value[key]
        .as_array()
        .into_iter()
        .flatten()
        .take(500)
        .filter(|m| m["hidden"] != true)
        .filter_map(|entry| {
            let (id, label, variants) = if provider == Provider::Muse {
                (
                    field(entry, "modelId"),
                    field(entry, "displayLabel"),
                    &entry["variants"],
                )
            } else {
                (
                    field(entry, "model"),
                    field(entry, "displayName"),
                    &entry["supportedReasoningEfforts"],
                )
            };
            if id.is_empty()
                || (RunOptions {
                    model: id.clone(),
                    reasoning: String::new(),
                })
                .validate(provider)
                .is_err()
            {
                return None;
            }
            let efforts: Vec<String> = variants
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|effort| {
                    effort
                        .as_str()
                        .or_else(|| effort["reasoningEffort"].as_str())
                })
                .filter(|v| EFFORTS.contains(v))
                .map(str::to_owned)
                .collect();
            let mut default_effort = field(entry, "defaultReasoningEffort");
            // Muse's CLI starts at high; only offer it when this model supports it.
            if provider == Provider::Muse
                && default_effort.is_empty()
                && efforts.iter().any(|e| e == "high")
            {
                default_effort = "high".into();
            }
            Some(Model {
                label: if label.is_empty() { id.clone() } else { label },
                id,
                description: field(entry, "description"),
                efforts,
                default_effort,
                is_default: entry["isDefault"] == true,
            })
        })
        .collect()
}
fn parse_agy_models(output: &str) -> Vec<Model> {
    let mut result: Vec<Model> = vec![];
    for line in output.lines().take(1000) {
        let line = line.trim();
        let Some((id, label)) = line.split_once(char::is_whitespace) else {
            continue;
        };
        let label = label.trim();
        if !id.contains('-')
            || label.is_empty()
            || id.starts_with('-')
            || id.ends_with(':')
            || (RunOptions {
                model: id.into(),
                reasoning: String::new(),
            })
            .validate(Provider::Antigravity)
            .is_err()
        {
            continue;
        }
        let effort = ["low", "medium", "high", "xhigh", "max"]
            .into_iter()
            .find(|e| id.ends_with(&format!("-{e}")));
        let family = effort
            .map(|e| id.trim_end_matches(&format!("-{e}")))
            .unwrap_or(id);
        if let Some(existing) = result.iter_mut().find(|m| {
            m.id.rsplit_once('-')
                .is_some_and(|(base, _)| base == family)
        }) {
            if let Some(effort) = effort {
                if !existing.efforts.contains(&effort.into()) {
                    existing.efforts.push(effort.into());
                }
                continue;
            }
        }
        let label = if let Some(effort) = effort {
            let suffix = if effort == "xhigh" {
                " (XHigh)".to_string()
            } else {
                format!(" ({})", effort_label(effort))
            };
            label.strip_suffix(&suffix).unwrap_or(label)
        } else {
            label
        };
        result.push(Model {
            id: id.into(),
            label: label.into(),
            description: String::new(),
            efforts: effort.map(|e| vec![e.into()]).unwrap_or_default(),
            default_effort: effort.unwrap_or_default().into(),
            is_default: false,
        });
    }
    for model in &mut result {
        model
            .efforts
            .sort_by_key(|e| EFFORTS.iter().position(|v| v == e).unwrap_or(99));
    }
    result
}
fn effort_label(value: &str) -> String {
    let mut c = value.chars();
    c.next()
        .map(|first| first.to_uppercase().collect::<String>() + c.as_str())
        .unwrap_or_default()
}
fn resolve_defaults(models: &[Model], configured: RunOptions) -> RunOptions {
    let model_id = if configured.model.is_empty() {
        models
            .iter()
            .find(|m| m.is_default)
            .or_else(|| models.first())
            .map(|m| m.id.clone())
            .unwrap_or_default()
    } else {
        configured.model
    };
    let model = models.iter().find(|m| m.id == model_id);
    let reasoning = match model {
        Some(model) => [configured.reasoning.as_str(), model.default_effort.as_str()]
            .into_iter()
            .find(|effort| model.efforts.iter().any(|e| e == effort))
            .map(str::to_owned)
            .or_else(|| model.efforts.first().cloned())
            .unwrap_or_default(),
        None => configured.reasoning,
    };
    RunOptions {
        model: model_id,
        reasoning,
    }
}
fn parse_claude_models(value: &Value) -> Vec<Model> {
    value["models"]
        .as_array()
        .into_iter()
        .flatten()
        .take(500)
        .filter_map(|entry| {
            let id = field(entry, "value");
            if id.is_empty()
                || (RunOptions {
                    model: id.clone(),
                    reasoning: String::new(),
                })
                .validate(Provider::Claude)
                .is_err()
            {
                return None;
            }
            let efforts: Vec<String> = entry["supportedEffortLevels"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|v| ["low", "medium", "high", "xhigh", "max"].contains(v))
                .map(str::to_owned)
                .collect();
            let default_effort = if efforts.iter().any(|e| e == "medium") {
                "medium".into()
            } else {
                efforts.first().cloned().unwrap_or_default()
            };
            let label = field(entry, "displayName");
            Some(Model {
                label: if label.is_empty() { id.clone() } else { label },
                is_default: id == "default",
                id,
                description: field(entry, "description"),
                efforts,
                default_effort,
            })
        })
        .collect()
}
fn discover_claude() -> Result<Catalog, String> {
    let path = Provider::Claude
        .resolve()
        .ok_or_else(|| Provider::Claude.missing())?;
    if !crate::provider_auth::claude_is_authenticated(&path) {
        return Err("Sign in to Claude to load available models, then refresh.".into());
    }
    let mut cmd = command_path(&path);
    cmd.args([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
    ]);
    let mut process = Process(
        crate::child_process::Child::spawn(&mut cmd)
            .map_err(|_| "Could not load Claude models.")?,
    );
    let mut input = process
        .0
        .stdin
        .take()
        .ok_or("Claude model discovery input unavailable.")?;
    let out = process
        .0
        .stdout
        .take()
        .ok_or("Claude model discovery output unavailable.")?;
    writeln!(
        input,
        "{}",
        json!({"type":"control_request","request_id":"velum-models","request":{"subtype":"initialize"}})
    )
    .and_then(|_| input.flush())
    .map_err(|_| "Could not request Claude models.")?;
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(out.take(2 * 1024 * 1024))
            .lines()
            .take(500)
            .map_while(Result::ok)
        {
            if line.len() > 1024 * 1024 {
                break;
            }
            if let Ok(value) = serde_json::from_str::<Value>(&line) {
                if value["type"] == "control_response"
                    && value["response"]["request_id"] == "velum-models"
                {
                    let _ = tx.send(value);
                    break;
                }
            }
        }
    });
    let reply = rx
        .recv_timeout(Duration::from_secs(15))
        .map_err(|_| "Claude took too long to list models. Check your sign-in and refresh.")?;
    drop(input);
    if reply["response"]["subtype"] != "success" {
        return Err("Sign in to Claude to load available models, then refresh.".into());
    }
    let models = parse_claude_models(&reply["response"]["response"]);
    Ok(Catalog {
        defaults: resolve_defaults(&models, RunOptions::default()),
        notice: models
            .is_empty()
            .then(|| "The CLI returned no selectable models. Refresh or enter a model ID.".into()),
        models,
    })
}
fn parse_bonsai_models(value: &Value) -> Vec<Model> {
    value["models"]
        .as_array()
        .into_iter()
        .flatten()
        .take(50)
        .filter_map(|entry| {
            let id = field(entry, "id");
            if id.is_empty()
                || (RunOptions {
                    model: id.clone(),
                    reasoning: String::new(),
                })
                .validate(Provider::Bonsai)
                .is_err()
            {
                return None;
            }
            let efforts: Vec<String> = entry["efforts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|v| ["none", "low", "medium", "xhigh"].contains(v))
                .map(str::to_owned)
                .collect();
            let default_effort = field(entry, "default_effort");
            let default_effort = if !default_effort.is_empty() && efforts.contains(&default_effort)
            {
                default_effort
            } else if efforts.iter().any(|e| e == "medium") {
                "medium".into()
            } else {
                efforts.first().cloned().unwrap_or_default()
            };
            let label = field(entry, "label");
            Some(Model {
                label: if label.is_empty() { id.clone() } else { label },
                is_default: entry["is_default"].as_bool().unwrap_or(false),
                id,
                description: field(entry, "description"),
                efforts,
                default_effort,
            })
        })
        .collect()
}
fn discover_bonsai() -> Result<Catalog, String> {
    let mut cmd = command(Provider::Bonsai)?;
    cmd.args(["models", "--json"]).stdin(Stdio::null());
    let mut process = Process(
        crate::child_process::Child::spawn(&mut cmd)
            .map_err(|_| "Could not launch Bonsai CLI for model discovery.")?,
    );
    let mut out = process
        .0
        .stdout
        .take()
        .ok_or("Bonsai model output unavailable.")?
        .take(256 * 1024);
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut data = String::new();
        let _ = out.read_to_string(&mut data);
        let _ = tx.send(data);
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    let output = rx
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| "Bonsai took too long to list models. Refresh to try again.")?;
    let status = loop {
        if let Some(status) = process
            .0
            .try_wait()
            .map_err(|_| "Bonsai model discovery stopped.")?
        {
            break status;
        }
        if Instant::now() >= deadline {
            return Err("Bonsai took too long to list models. Refresh to try again.".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    if !status.success() {
        return Err("Bonsai model discovery exited with an error.".into());
    }
    let parsed: Value =
        serde_json::from_str(&output).map_err(|_| "Bonsai returned invalid model catalog JSON.")?;
    let models = parse_bonsai_models(&parsed);
    Ok(Catalog {
        defaults: resolve_defaults(&models, RunOptions::default()),
        notice: models
            .is_empty()
            .then(|| "Bonsai returned no selectable models. Refresh or enter a model ID.".into()),
        models,
    })
}
/// `opencode models` prints one `provider/model` id per line; `mimo models`
/// appends ` — window 1.05M, compacts at 944K`, kept as the description.
fn parse_opencode_models(provider: Provider, output: &str) -> Vec<Model> {
    let mut result: Vec<Model> = vec![];
    for line in output.lines().take(1000) {
        let line = line.trim();
        let id = line.split_whitespace().next().unwrap_or_default();
        let description = line[id.len()..]
            .trim()
            .trim_start_matches(['—', '-'])
            .trim();
        if id.is_empty()
            || !id.contains('/')
            || id.starts_with('-')
            || (RunOptions {
                model: id.into(),
                reasoning: String::new(),
            })
            .validate(provider)
            .is_err()
        {
            continue;
        }
        if result.iter().any(|m: &Model| m.id == id) {
            continue;
        }
        result.push(Model {
            label: id.into(),
            id: id.into(),
            description: description.into(),
            efforts: vec![],
            default_effort: String::new(),
            is_default: false,
        });
    }
    result
}

fn discover_opencode(provider: Provider) -> Result<Catalog, String> {
    let label = provider.label();
    let mut cmd = command(provider)?;
    cmd.arg("models").stdin(Stdio::null());
    let mut process = Process(
        crate::child_process::Child::spawn(&mut cmd)
            .map_err(|_| format!("Could not load {label} models."))?,
    );
    let mut out = process
        .0
        .stdout
        .take()
        .ok_or("Model output unavailable.")?
        .take(1024 * 1024);
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut data = String::new();
        let _ = out.read_to_string(&mut data);
        let _ = tx.send(data);
    });
    let deadline = Instant::now() + Duration::from_secs(20);
    let output = rx
        .recv_timeout(Duration::from_secs(20))
        .map_err(|_| format!("{label} took too long to list models. Refresh to try again."))?;
    let status = loop {
        if let Some(status) = process
            .0
            .try_wait()
            .map_err(|_| format!("{label} model discovery stopped."))?
        {
            break status;
        }
        if Instant::now() >= deadline {
            return Err(format!("{label} took too long to list models. Refresh to try again."));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    if !status.success() {
        return Err(format!("Sign in to {label} to load available models, then refresh."));
    }
    let models = parse_opencode_models(provider, &output);
    let notice = if models.is_empty() {
        Some("The CLI returned no selectable models. Refresh or enter a model ID.".into())
    } else if provider == Provider::MiMo && !mimo_signed_in() {
        // `mimo models` lists models without credentials; turns then 401.
        Some("No saved MiMo Code credentials. Run `mimo providers login` in the Terminal view, then refresh.".into())
    } else {
        None
    };
    Ok(Catalog {
        defaults: resolve_defaults(&models, RunOptions::default()),
        notice,
        models,
    })
}

/// MiMo Code (like OpenCode) keeps logins in `<XDG data>/mimocode/auth.json`.
fn mimo_signed_in() -> bool {
    let data = std::env::var_os("XDG_DATA_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| crate::pty::home_dir().join(".local/share"));
    std::fs::read(data.join("mimocode/auth.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value.as_object().map(|o| !o.is_empty()))
        .unwrap_or(false)
}

/// SubQ's catalog is static: Savant is the only chat model family, and the
/// API key (not a CLI login) decides access.
fn discover_subq() -> Result<Catalog, String> {
    let efforts = || vec!["low".into(), "high".into(), "max".into()];
    let models = vec![
        Model {
            id: "subq-savant-1.4".into(),
            label: "SubQ Savant 1.4".into(),
            description: "4M-token long-context reasoning · $0.10 in / $0.50 out per 1M".into(),
            efforts: efforts(),
            default_effort: "high".into(),
            is_default: true,
        },
        Model {
            id: "subq-savant-latest".into(),
            label: "SubQ Savant (latest)".into(),
            description: "Alias that follows the newest Savant release".into(),
            efforts: efforts(),
            default_effort: "high".into(),
            is_default: false,
        },
    ];
    Ok(Catalog {
        defaults: resolve_defaults(&models, RunOptions::default()),
        notice: (!crate::subq::key_status().configured).then(|| {
            "Add your SubQ API key (SubQ API key button) before the first turn.".into()
        }),
        models,
    })
}

/// SillyTavern's catalog comes from the bridge's `models` (the connection ST
/// is configured to use, plus the `current` alias). The ST server must be
/// running for turns, but catalog discovery only needs the bridge.
fn discover_sillytavern() -> Result<Catalog, String> {
    let mut cmd = command(Provider::SillyTavern)?;
    cmd.arg("models").stdin(Stdio::null());
    let mut process = Process(
        crate::child_process::Child::spawn(&mut cmd)
            .map_err(|_| "Could not launch the SillyTavern bridge for model discovery.".to_string())?,
    );
    let mut out = process
        .0
        .stdout
        .take()
        .ok_or("SillyTavern model output unavailable.")?
        .take(256 * 1024);
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut data = String::new();
        let _ = out.read_to_string(&mut data);
        let _ = tx.send(data);
    });
    let output = rx
        .recv_timeout(Duration::from_secs(20))
        .map_err(|_| "SillyTavern model discovery timed out.".to_string())?;
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if process
            .0
            .try_wait()
            .map_err(|_| "SillyTavern model discovery stopped.".to_string())?
            .is_some()
        {
            break;
        }
        if Instant::now() >= deadline {
            return Err("SillyTavern took too long to list models. Refresh to try again.".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut models = parse_opencode_models(Provider::SillyTavern, &output);
    if models.is_empty() {
        models.push(Model {
            id: "current".into(),
            label: "SillyTavern current connection".into(),
            description: "Uses the Chat Completion connection configured in SillyTavern".into(),
            efforts: vec![],
            default_effort: String::new(),
            is_default: true,
        });
    }
    for model in &mut models {
        model.efforts = vec![];
        model.default_effort = String::new();
    }
    Ok(Catalog {
        defaults: resolve_defaults(&models, RunOptions::default()),
        notice: Some(
            "Uses your running SillyTavern server (default http://127.0.0.1:8000) and the Chat Completion connection configured there. Chat only; no tools.".into(),
        ),
        models,
    })
}

fn discover(provider: Provider) -> Result<Catalog, String> {
    if provider == Provider::SubQ {
        return discover_subq();
    }
    if provider == Provider::SillyTavern {
        return discover_sillytavern();
    }
    if matches!(provider, Provider::OpenCode | Provider::MiMo) {
        return discover_opencode(provider);
    }
    if provider == Provider::Bonsai {
        return discover_bonsai();
    }
    if provider == Provider::Claude {
        return discover_claude();
    }
    if provider == Provider::Antigravity {
        let mut cmd = command(provider)?;
        cmd.arg("models").stdin(Stdio::null());
        let mut process = Process(
            crate::child_process::Child::spawn(&mut cmd)
                .map_err(|_| "Could not load Antigravity models.")?,
        );
        let mut out = process
            .0
            .stdout
            .take()
            .ok_or("Model output unavailable.")?
            .take(1024 * 1024);
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut data = String::new();
            let _ = out.read_to_string(&mut data);
            let _ = tx.send(data);
        });
        let deadline = Instant::now() + Duration::from_secs(15);
        let output = rx.recv_timeout(Duration::from_secs(15)).map_err(|_| {
            "Antigravity took too long to list models. Check your connection and refresh."
        })?;
        let status = loop {
            if let Some(status) = process
                .0
                .try_wait()
                .map_err(|_| "Antigravity model discovery stopped.")?
            {
                break status;
            }
            if Instant::now() >= deadline {
                return Err(
                    "Antigravity took too long to list models. Refresh to try again.".into(),
                );
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        if !status.success() {
            return Err("Sign in to Antigravity to load available models, then refresh.".into());
        }
        let models = parse_agy_models(&output);
        return Ok(Catalog {
            defaults: resolve_defaults(&models, RunOptions::default()),
            notice: models.is_empty().then(|| {
                "The CLI returned no selectable models. Refresh or enter a model ID.".into()
            }),
            models,
        });
    }
    let mut rpc = Rpc::start(provider)?;
    let mut models = vec![];
    let mut cursor = Value::Null;
    for id in 1..=10 {
        let params = if provider == Provider::Muse {
            json!({})
        } else {
            json!({"limit":100,"includeHidden":false,"cursor":cursor})
        };
        let page = rpc.request(id, "model/list", params)?;
        models.extend(parse_rpc_models(provider, &page));
        cursor = page["nextCursor"].clone();
        if provider == Provider::Muse || cursor.is_null() {
            break;
        }
    }
    models.dedup_by(|a, b| a.id == b.id);
    let mut configured = RunOptions::default();
    if provider == Provider::Codex {
        // Read only the model preferences, never return the rest of the CLI config.
        rpc.deadline = rpc.deadline.min(Instant::now() + Duration::from_secs(2));
        if let Ok(value) = rpc.request(20, "config/read", json!({"includeLayers":false})) {
            let candidate = RunOptions {
                model: field(&value["config"], "model"),
                reasoning: field(&value["config"], "model_reasoning_effort"),
            };
            if candidate.validate(provider).is_ok() {
                configured = candidate;
            }
        }
    }
    Ok(Catalog {
        defaults: resolve_defaults(&models, configured),
        notice: models
            .is_empty()
            .then(|| "The CLI returned no model catalog. Refresh or enter a model ID.".into()),
        models,
    })
}
pub fn invalidate(provider: Provider) {
    CATALOGS.lock().unwrap().remove(&provider);
}
pub fn catalog(provider: Provider, refresh: bool) -> Catalog {
    if !refresh {
        if let Some((time, catalog)) = CATALOGS.lock().unwrap().get(&provider) {
            if time.elapsed() < Duration::from_secs(300) {
                return catalog.clone();
            }
        }
    }
    match discover(provider) {
        Ok(catalog) => {
            CATALOGS
                .lock()
                .unwrap()
                .insert(provider, (Instant::now(), catalog.clone()));
            catalog
        }
        Err(notice) => Catalog {
            models: vec![],
            notice: Some(notice),
            defaults: RunOptions::default(),
        },
    }
}
#[tauri::command]
pub async fn provider_models(provider: Provider, refresh: Option<bool>) -> Result<Catalog, String> {
    tauri::async_runtime::spawn_blocking(move || catalog(provider, refresh.unwrap_or(false)))
        .await
        .map_err(|_| "Could not load models.".into())
}

#[derive(Clone, Serialize)]
pub struct Warmup {
    pub installed: bool,
    pub version: Option<String>,
    pub catalog_models: usize,
    pub catalog_notice: Option<String>,
    pub elapsed_ms: u64,
}

/// First stdout line of `program args`, or `None` when the binary is missing,
/// exits nonzero, or outlives `timeout`. The caller owns the process tree and
/// polls stdout itself; every return reaps the child and closes its job.
fn cli_first_line(program: &std::path::Path, args: &[&str], timeout: Duration) -> Option<String> {
    let mut command = command_path(program);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = crate::child_process::Child::spawn(&mut command).ok()?;
    let stdout = child.stdout.take()?;
    let mut output = crate::child_process::Output::new(stdout, None).ok()?;
    let deadline = Instant::now() + timeout;
    let mut first = None;
    loop {
        if Instant::now() >= deadline {
            return None;
        }
        let batch = output.poll().ok()?;
        if first.is_none() {
            first = batch
                .stdout
                .first()
                .map(|line| line.chars().take(200).collect::<String>());
        }
        if let Some(status) = child.try_wait().ok()? {
            if !status.success() {
                return None;
            }
            if first.is_some() || output.closed() {
                return first.filter(|line| !line.trim().is_empty());
            }
        }
        if !batch.activity {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

/// Prove the CLI launches and prefill the model catalog cache at startup.
/// Advisory only: every turn still validates and every exec still pays the
/// provider's own connection cost (a persistent host is the follow-up).
pub fn warmup(provider: Provider) -> Warmup {
    let started = Instant::now();
    let path = provider.resolve();
    let version = path
        .as_deref()
        .and_then(|path| cli_first_line(path, &["--version"], Duration::from_secs(30)));
    let found = if version.is_some() {
        catalog(provider, false)
    } else {
        Catalog {
            notice: Some(
                "The CLI did not answer its version check. Check the Terminal view, then refresh."
                    .into(),
            ),
            ..Default::default()
        }
    };
    Warmup {
        installed: path.is_some(),
        version,
        catalog_models: found.models.len(),
        catalog_notice: found.notice,
        elapsed_ms: started.elapsed().as_millis().min(u64::MAX as u128) as u64,
    }
}

/// Real usage counters straight from `opencode stats --json` (tokens, cost,
/// sessions, prompts over the last N days). Free models cost $0, so this is
/// usage-so-far, never a percent of a plan cap.
#[derive(Clone, Serialize)]
pub struct OpencodeStats {
    pub days: i64,
    pub sessions: u64,
    pub prompts: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
    pub cache_read: u64,
    pub cost: f64,
}

pub fn opencode_stats(days: i64) -> Result<OpencodeStats, String> {
    let days = if days <= 0 || days > 365 { 7 } else { days };
    let mut cmd = command(Provider::OpenCode)?;
    cmd.args(["stats", "--json", "--days", &days.to_string()])
        .stdin(Stdio::null());
    let mut process = Process(
        crate::child_process::Child::spawn(&mut cmd)
            .map_err(|_| "Could not launch `opencode stats`.")?,
    );
    let mut out = process
        .0
        .stdout
        .take()
        .ok_or("OpenCode stats output unavailable.")?
        .take(1024 * 1024);
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut data = String::new();
        let _ = out.read_to_string(&mut data);
        let _ = tx.send(data);
    });
    let deadline = Instant::now() + Duration::from_secs(20);
    let output = rx
        .recv_timeout(Duration::from_secs(20))
        .map_err(|_| "OpenCode stats took too long. Refresh to try again.")?;
    let status = loop {
        if let Some(status) = process
            .0
            .try_wait()
            .map_err(|_| "OpenCode stats stopped.")?
        {
            break status;
        }
        if Instant::now() >= deadline {
            return Err("OpenCode stats took too long. Refresh to try again.".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    if !status.success() {
        return Err("OpenCode stats exited with an error.".into());
    }
    let parsed: Value =
        serde_json::from_str(&output).map_err(|_| "OpenCode stats returned invalid JSON.")?;
    let count = |key: &str| parsed[key].as_u64().unwrap_or(0);
    Ok(OpencodeStats {
        days,
        sessions: count("sessions"),
        prompts: count("prompts"),
        input_tokens: parsed["tokens"]["input"].as_u64().unwrap_or(0),
        output_tokens: parsed["tokens"]["output"].as_u64().unwrap_or(0),
        reasoning_tokens: parsed["tokens"]["reasoning"].as_u64().unwrap_or(0),
        cache_read: parsed["tokens"]["cache"]["read"].as_u64().unwrap_or(0),
        cost: parsed["cost"].as_f64().unwrap_or(0.0),
    })
}

#[tauri::command]
pub async fn provider_opencode_stats(days: Option<i64>) -> Result<OpencodeStats, String> {
    tauri::async_runtime::spawn_blocking(move || opencode_stats(days.unwrap_or(7)))
        .await
        .map_err(|_| "Could not load OpenCode stats.".to_string())?
}

#[tauri::command]
pub async fn provider_warmup(provider: Provider) -> Result<Warmup, String> {
    tauri::async_runtime::spawn_blocking(move || warmup(provider))
        .await
        .map_err(|_| "Could not warm up the provider.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn warmup_reports_install_state_without_failing() {
        let report = warmup(Provider::Muse);
        assert_eq!(report.installed, Provider::Muse.resolve().is_some());
        if !report.installed {
            assert!(report.version.is_none());
        }
        if let Some(version) = report.version {
            assert!(!version.trim().is_empty());
        }
    }
    /// Verify a real timeout and cleanup, including the shim's descendants.
    /// The fixture records only its own PIDs and actually sleeps past the
    /// deadline; shell utilities that exit when stdin is redirected cannot
    /// accidentally make this test pass.
    #[cfg(windows)]
    #[test]
    fn cli_first_line_returns_output_and_enforces_timeout() {
        let shell = std::path::Path::new("cmd");
        assert_eq!(
            cli_first_line(shell, &["/C", "echo hello"], Duration::from_secs(10)).as_deref(),
            Some("hello")
        );
        let fixture = crate::child_process::tests::Fixture::new(&format!(
            "{}\nStart-Sleep -Seconds 60",
            crate::child_process::tests::SPAWN_DESCENDANT
        ));
        let before = Instant::now();
        assert!(cli_first_line(
            &fixture.script,
            &[fixture.pids.to_str().unwrap()],
            crate::child_process::tests::STARTUP_TIMEOUT
        )
        .is_none());
        assert!(
            before.elapsed()
                < crate::child_process::tests::STARTUP_TIMEOUT + Duration::from_secs(5)
        );
        let pids = fixture.recorded_pids();
        assert_eq!(
            pids.len(),
            2,
            "both the probe and its descendant must have started"
        );
        crate::child_process::tests::assert_stopped(&pids);
        assert!(cli_first_line(
            std::path::Path::new("velum-missing-binary-xyz"),
            &[],
            Duration::from_secs(5)
        )
        .is_none());
    }
    #[test]
    fn catalogs_keep_model_specific_efforts_and_hide_hidden_models() {
        let result = parse_rpc_models(
            Provider::Codex,
            &json!({"data":[{"model":"one","displayName":"One","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]},{"model":"hidden","hidden":true}]}),
        );
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].efforts, vec!["low", "high"]);
        let muse = parse_rpc_models(
            Provider::Muse,
            &json!({"models":[{"modelId":"spark","variants":["high","max"]}]}),
        );
        assert_eq!(muse[0].efforts, vec!["high", "max"]);
        assert_eq!(muse[0].default_effort, "high");
    }
    #[test]
    fn real_defaults_honor_configured_models_and_supported_efforts() {
        let models = parse_rpc_models(
            Provider::Codex,
            &json!({"data":[
                {"model":"fast","supportedReasoningEfforts":[{"reasoningEffort":"low"}],"defaultReasoningEffort":"low"},
                {"model":"deep","isDefault":true,"supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}],"defaultReasoningEffort":"high"},
                {"model":"basic","supportedReasoningEfforts":[]}
            ]}),
        );
        assert_eq!(
            resolve_defaults(&models, RunOptions::default()),
            RunOptions {
                model: "deep".into(),
                reasoning: "high".into()
            }
        );
        assert_eq!(
            resolve_defaults(
                &models,
                RunOptions {
                    model: "fast".into(),
                    reasoning: "max".into()
                }
            ),
            RunOptions {
                model: "fast".into(),
                reasoning: "low".into()
            }
        );
        assert_eq!(
            resolve_defaults(
                &models,
                RunOptions {
                    model: "deep".into(),
                    reasoning: "low".into()
                }
            )
            .reasoning,
            "low"
        );
        assert!(resolve_defaults(
            &models,
            RunOptions {
                model: "basic".into(),
                reasoning: "high".into()
            }
        )
        .reasoning
        .is_empty());
        let custom = RunOptions {
            model: "custom/model".into(),
            reasoning: "high".into(),
        };
        assert_eq!(resolve_defaults(&models, custom.clone()), custom);
        assert_eq!(
            resolve_defaults(&[], RunOptions::default()),
            RunOptions::default()
        );
    }
    #[test]
    fn opencode_models_parse_and_reasoning_is_rejected() {
        let models = parse_opencode_models(
            Provider::OpenCode,
            "opencode/big-pickle\nopencode/claude-sonnet-4-5\n\nnot-a-model\nopencode/big-pickle\n--bad\n",
        );
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "opencode/big-pickle");
        assert!(models.iter().all(|m| m.efforts.is_empty()));
        assert!(RunOptions {
            model: "opencode/big-pickle".into(),
            reasoning: "high".into()
        }
        .validate(Provider::OpenCode)
        .is_err());
        assert!(RunOptions {
            model: "opencode/big-pickle".into(),
            reasoning: String::new()
        }
        .validate(Provider::OpenCode)
        .is_ok());
        let defaults = resolve_defaults(&models, RunOptions::default());
        assert_eq!(defaults.model, "opencode/big-pickle");
        assert!(defaults.reasoning.is_empty());
    }
    #[test]
    fn mimo_models_strip_window_suffix_and_reject_reasoning() {
        // Real `mimo models` output (MiMo Code 0.1.18).
        let models = parse_opencode_models(
            Provider::MiMo,
            "xiaomi/mimo-v2.6-flash — window 1.05M, compacts at 944K
xiaomi/mimo-v2.6-pro — window 1.05M, compacts at 944K

",
        );
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "xiaomi/mimo-v2.6-flash");
        assert_eq!(models[1].description, "window 1.05M, compacts at 944K");
        assert!(RunOptions {
            model: "xiaomi/mimo-v2.6-pro".into(),
            reasoning: "high".into()
        }
        .validate(Provider::MiMo)
        .is_err());
    }
    #[test]
    fn antigravity_groups_only_returned_effort_variants() {
        let models=parse_agy_models("Fetching available models...\ngemini-test-high   Gemini Test (High)\ngemini-test-xhigh   Gemini Test (XHigh)\ngemini-test-medium   Gemini Test (Medium)\nclaude-test   Claude Test (Thinking)\n");
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].label, "Gemini Test");
        assert_eq!(models[0].efforts, vec!["medium", "high", "xhigh"]);
        assert!(models[1].efforts.is_empty());
        assert!(RunOptions {
            model: "gemini-test-high".into(),
            reasoning: "xhigh".into()
        }
        .validate(Provider::Antigravity)
        .is_ok());
    }
    #[test]
    fn options_are_data_and_use_each_cli_flag() {
        let options = RunOptions {
            model: "provider/model-1".into(),
            reasoning: "high".into(),
        };
        assert!(options.validate(Provider::Muse).is_ok());
        assert_eq!(
            options.args(Provider::Codex),
            vec![
                "--model",
                "provider/model-1",
                "-c",
                "model_reasoning_effort='high'"
            ]
        );
        assert!(options
            .args(Provider::Muse)
            .contains(&"--reasoning-effort".into()));
        assert!(options
            .args(Provider::Antigravity)
            .contains(&"--effort".into()));
        for model in ["--yolo", "x\n--yolo", "x\";whoami", "x & whoami"] {
            assert!(RunOptions {
                model: model.into(),
                reasoning: String::new()
            }
            .validate(Provider::Muse)
            .is_err());
        }
        assert!(RunOptions {
            model: String::new(),
            reasoning: "ultra".into()
        }
        .validate(Provider::Antigravity)
        .is_err());
        assert!(RunOptions::default().args(Provider::Codex).is_empty());
    }
    #[test]
    fn claude_models_and_effort_options_parse_cleanly() {
        let parsed = parse_claude_models(&json!({
            "models": [
                {"value": "default", "displayName": "Default (recommended)", "description": "Opus", "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
                {"value": "sonnet", "displayName": "Sonnet", "description": "Sonnet", "supportedEffortLevels": ["low", "medium", "high"]},
                {"value": "--bad", "displayName": "Bad"}
            ]
        }));
        assert_eq!(parsed.len(), 2);
        assert!(parsed[0].is_default);
        assert_eq!(parsed[0].default_effort, "medium");
        assert_eq!(
            parsed[0].efforts,
            vec!["low", "medium", "high", "xhigh", "max"]
        );
        let opts = RunOptions {
            model: "sonnet".into(),
            reasoning: "xhigh".into(),
        };
        assert!(opts.validate(Provider::Claude).is_ok());
        assert_eq!(
            opts.args(Provider::Claude),
            vec!["--model", "sonnet", "--effort", "xhigh"]
        );
        assert!(RunOptions {
            model: String::new(),
            reasoning: "ultra".into()
        }
        .validate(Provider::Claude)
        .is_err());
    }
}
