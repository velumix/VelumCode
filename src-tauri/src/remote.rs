//! Tailscale HTTPS and authorized USB forwarding use separate loopback listeners.
//! HTTP clients have a deliberately small API and never receive Tauri IPC access.
use crate::{
    lan,
    remote_auth::{self, Auth, Device, Pending, Saved},
    runner,
    session_log::SessionLog,
    tailscale, tunnel, usb,
};
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{
        sse::{Event, KeepAlive},
        IntoResponse, Response, Sse,
    },
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    convert::Infallible,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, watch};

const COOKIE: &str = "__Host-muse";
const USB_COOKIE: &str = "muse-usb";
const LAN_COOKIE: &str = "muse-lan";
const TUNNEL_COOKIE: &str = "__Host-velum-tunnel";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Transport {
    Tailscale,
    Usb,
    Lan,
    Tunnel,
}

impl Transport {
    fn of_device(device: &Device) -> Self {
        if device.usb {
            Self::Usb
        } else if device.lan {
            Self::Lan
        } else if device.tunnel {
            Self::Tunnel
        } else {
            Self::Tailscale
        }
    }
    fn of_pairing(pair: &remote_auth::Pairing) -> Self {
        if pair.usb {
            Self::Usb
        } else if pair.lan {
            Self::Lan
        } else if pair.tunnel {
            Self::Tunnel
        } else {
            Self::Tailscale
        }
    }
    fn cookie_name(self) -> &'static str {
        match self {
            Self::Tailscale => COOKIE,
            Self::Usb => USB_COOKIE,
            Self::Lan => LAN_COOKIE,
            Self::Tunnel => TUNNEL_COOKIE,
        }
    }
}

struct UsbLink {
    device: usb::Device,
    _stop: oneshot::Sender<()>,
}

struct LanLink {
    ip: std::net::Ipv4Addr,
    origin: String,
    _stop: oneshot::Sender<()>,
}

struct TunnelLink {
    origin: String,
    _stop: oneshot::Sender<()>,
    process: Option<tokio::process::Child>,
}

struct Inner {
    auth: Auth,
    origin: Option<String>,
    server: Option<oneshot::Sender<()>>,
    serve: Option<tokio::process::Child>,
    tailscale: tailscale::Status,
    error: Option<String>,
    usb: Option<UsbLink>,
    usb_paused: bool,
    lan: Option<LanLink>,
    lan_status: lan::Status,
    lan_error: Option<String>,
    tunnel: Option<TunnelLink>,
    tunnel_status: tunnel::Status,
    tunnel_error: Option<String>,
    pushed_tunnel: Option<(String, String)>,
}

pub struct Core {
    inner: Mutex<Inner>,
    changes: watch::Sender<u64>,
    operation: tokio::sync::Mutex<()>,
    path: PathBuf,
}
pub struct RemoteState(Arc<Core>);

#[derive(Clone)]
struct WebState {
    core: Arc<Core>,
    app: Option<AppHandle>,
    transport: Transport,
}

impl WebState {
    fn origin(&self, inner: &Inner) -> Option<String> {
        match self.transport {
            Transport::Tailscale => inner.origin.clone(),
            Transport::Usb => inner.usb.as_ref().map(|_| usb::ORIGIN.into()),
            Transport::Lan => inner.lan.as_ref().map(|link| link.origin.clone()),
            Transport::Tunnel => inner.tunnel.as_ref().map(|link| link.origin.clone()),
        }
    }
    fn cookie(&self, token: &str, age: u64) -> String {
        let secure = if matches!(self.transport, Transport::Tailscale | Transport::Tunnel) {
            " Secure;"
        } else {
            ""
        };
        format!(
            "{}={token}; Path=/; HttpOnly;{secure} SameSite=Strict; Max-Age={age}",
            self.transport.cookie_name()
        )
    }
}

#[derive(Clone, Serialize)]
pub struct Status {
    enabled: bool,
    url: Option<String>,
    tailscale: tailscale::Status,
    devices: Vec<Device>,
    pending: Option<Pending>,
    error: Option<String>,
    usb: Option<usb::Device>,
    lan_enabled: bool,
    lan_url: Option<String>,
    lan_error: Option<String>,
    lan: lan::Status,
    tunnel_enabled: bool,
    tunnel_url: Option<String>,
    tunnel_error: Option<String>,
    tunnel: tunnel::Status,
}

type ApiResult = Result<Json<Value>, ApiError>;
struct ApiError(StatusCode, String);
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}
fn bad(message: impl Into<String>) -> ApiError {
    ApiError(StatusCode::BAD_REQUEST, message.into())
}
fn unauthorized() -> ApiError {
    ApiError(
        StatusCode::UNAUTHORIZED,
        "Pair this phone with VelumCode on your desktop.".into(),
    )
}

fn status(core: &Core) -> Status {
    let inner = core.inner.lock().unwrap();
    Status {
        enabled: inner.origin.is_some(),
        url: inner.origin.clone(),
        tailscale: inner.tailscale.clone(),
        devices: inner
            .auth
            .saved
            .devices
            .iter()
            .filter(|d| d.expires_at > remote_auth::now())
            .map(Device::public)
            .collect(),
        pending: inner.auth.pending(remote_auth::now()),
        error: inner.error.clone(),
        usb: inner.usb.as_ref().map(|link| link.device.clone()),
        lan_enabled: inner.lan.is_some(),
        lan_url: inner.lan.as_ref().map(|link| link.origin.clone()),
        lan_error: inner.lan_error.clone(),
        lan: inner.lan_status.clone(),
        tunnel_enabled: inner.tunnel.is_some(),
        tunnel_url: inner.tunnel.as_ref().map(|link| link.origin.clone()),
        tunnel_error: inner.tunnel_error.clone(),
        tunnel: inner.tunnel_status.clone(),
    }
}

impl Core {
    fn persist(&self, saved: &Saved) -> Result<(), String> {
        let parent = self
            .path
            .parent()
            .ok_or("Remote settings directory is unavailable.")?;
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let temporary = self.path.with_extension("json.tmp");
        std::fs::write(
            &temporary,
            serde_json::to_vec_pretty(saved).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        std::fs::rename(temporary, &self.path).map_err(|e| e.to_string())
    }
    fn notify(&self) {
        self.changes.send_modify(|n| *n = n.wrapping_add(1));
    }
}

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let config = std::env::var_os("MUSE_CODE_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or(app.path().app_config_dir()?);
    let path = config.join("remote.json");
    let saved: Saved = std::fs::read(&path)
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default();
    let resume = saved.enabled;
    let resume_lan = saved.lan_enabled;
    let resume_tunnel = saved.tunnel_enabled;
    let (changes, _) = watch::channel(0);
    let core = Arc::new(Core {
        inner: Mutex::new(Inner {
            auth: Auth::new(saved),
            origin: None,
            server: None,
            serve: None,
            tailscale: tailscale::Status::default(),
            error: None,
            usb: None,
            usb_paused: false,
            lan: None,
            lan_status: lan::status(),
            lan_error: None,
            tunnel: None,
            tunnel_status: tunnel::status(),
            tunnel_error: None,
            pushed_tunnel: None,
        }),
        changes,
        operation: tokio::sync::Mutex::new(()),
        path,
    });
    app.manage(RemoteState(core));
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        if resume_tunnel {
            let _ = remote_tunnel_enable(handle.clone(), true).await;
        }
        maintain_usb(&handle).await;
        if resume_lan {
            let _ = remote_lan_enable(handle.clone(), true).await;
        }
        if resume {
            let _ = remote_enable(handle.clone(), true).await;
        } else {
            let _ = remote_check_tailscale(handle.clone()).await;
        }
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            if handle
                .state::<crate::desktop::DesktopState>()
                .quitting
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                break;
            }
            let core = &handle.state::<RemoteState>().0;
            let stopped = core
                .inner
                .lock()
                .unwrap()
                .serve
                .as_mut()
                .is_some_and(|child| child.try_wait().map_or(true, |exit| exit.is_some()));
            if stopped {
                shutdown_tailscale(&handle);
                core.inner.lock().unwrap().error = Some("Tailscale disconnected. Check its connection, then enable remote access again.".into());
                let _ = remote_check_tailscale(handle.clone()).await;
            }
            let tunnel_stopped = core
                .inner
                .lock()
                .unwrap()
                .tunnel
                .as_mut()
                .and_then(|link| link.process.as_mut())
                .is_some_and(|child| child.try_wait().map_or(true, |exit| exit.is_some()));
            if tunnel_stopped {
                shutdown_tunnel(core);
                core.inner.lock().unwrap().tunnel_error = Some(
                    "Anywhere tunnel disconnected. Check your internet connection and turn it back on."
                        .into(),
                );
                publish(&handle, core);
            }
            maintain_usb(&handle).await;
            maintain_lan(&handle).await;
        }
    });
    Ok(())
}

pub fn changed(app: &AppHandle) {
    if let Some(state) = app.try_state::<RemoteState>() {
        state.0.notify();
    }
}
fn publish(app: &AppHandle, core: &Core) {
    core.notify();
    let _ = app.emit("remote-status", status(core));
}

fn shutdown_tailscale(app: &AppHandle) {
    if let Some(state) = app.try_state::<RemoteState>() {
        let mut inner = state.0.inner.lock().unwrap();
        inner.origin = None;
        if inner
            .auth
            .pairing
            .as_ref()
            .is_some_and(|pair| Transport::of_pairing(pair) == Transport::Tailscale)
        {
            inner.auth.pairing = None;
        }
        if let Some(server) = inner.server.take() {
            let _ = server.send(());
        }
        if let Some(mut child) = inner.serve.take() {
            let _ = child.start_kill();
        }
        state.0.notify();
    }
}

fn shutdown_lan(core: &Core) {
    let mut inner = core.inner.lock().unwrap();
    if inner
        .auth
        .pairing
        .as_ref()
        .is_some_and(|pair| Transport::of_pairing(pair) == Transport::Lan)
    {
        inner.auth.pairing = None;
    }
    inner.lan = None;
    core.notify();
}

fn shutdown_tunnel(core: &Core) {
    let mut inner = core.inner.lock().unwrap();
    if inner
        .auth
        .pairing
        .as_ref()
        .is_some_and(|pair| Transport::of_pairing(pair) == Transport::Tunnel)
    {
        inner.auth.pairing = None;
    }
    if let Some(mut link) = inner.tunnel.take() {
        if let Some(mut child) = link.process.take() {
            let _ = child.start_kill();
        }
    }
    core.notify();
}

fn take_usb(core: &Core) -> Option<usb::Device> {
    let mut inner = core.inner.lock().unwrap();
    if inner
        .auth
        .pairing
        .as_ref()
        .is_some_and(|pair| Transport::of_pairing(pair) == Transport::Usb)
    {
        inner.auth.pairing = None;
    }
    inner.usb.take().map(|link| link.device)
}

pub fn shutdown(app: &AppHandle) {
    shutdown_tailscale(app);
    if let Some(state) = app.try_state::<RemoteState>() {
        shutdown_lan(&state.0);
        shutdown_tunnel(&state.0);
        if let Some(device) = take_usb(&state.0) {
            tauri::async_runtime::spawn(async move {
                usb::disconnect(&device.serial).await;
            });
        }
        state.0.notify();
    }
}

async fn start_usb_listener(
    app: &AppHandle,
    core: &Arc<Core>,
    device: usb::Device,
) -> Result<(), String> {
    if app.asset_resolver().get("remote.html".into()).is_none() {
        return Err("Build the phone interface and restart VelumCode.".into());
    }
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, usb::PORT))
        .await
        .map_err(|_| {
            "USB port 43827 is in use. Close the other app using that port and try again."
        })?;
    usb::connect(&device.serial).await?;
    let (stop, stopped) = oneshot::channel();
    core.inner.lock().unwrap().usb = Some(UsbLink {
        device,
        _stop: stop,
    });
    let web = WebState {
        core: core.clone(),
        app: Some(app.clone()),
        transport: Transport::Usb,
    };
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if axum::serve(listener, router(web))
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await
            .is_err()
        {
            let _ = remote_usb_disconnect(handle).await;
        }
    });
    Ok(())
}

async fn maintain_usb(app: &AppHandle) {
    let Some(state) = app.try_state::<RemoteState>() else {
        return;
    };
    let core = state.0.clone();
    let Ok(_operation) = core.operation.try_lock() else {
        return;
    };
    let (current, has_paired_usb, paused, tunnel_origin, already_pushed, has_paired_tunnel) = {
        let inner = core.inner.lock().unwrap();
        let now = remote_auth::now();
        let paired_usb = inner
            .auth
            .saved
            .devices
            .iter()
            .any(|d| d.usb && d.expires_at > now);
        let paired_tunnel = inner
            .auth
            .saved
            .devices
            .iter()
            .any(|d| d.tunnel && d.expires_at > now);
        (
            inner.usb.as_ref().map(|link| link.device.clone()),
            paired_usb,
            inner.usb_paused,
            inner.tunnel.as_ref().map(|link| link.origin.clone()),
            inner.pushed_tunnel.clone(),
            paired_tunnel,
        )
    };
    if let Some(origin) = tunnel_origin {
        if (has_paired_tunnel || has_paired_usb) && !paused && usb::executable().is_some() {
            if let Ok(attached) = usb::devices().await {
                for device in attached.into_iter().filter(|d| d.authorized) {
                    if already_pushed
                        .as_ref()
                        .is_some_and(|(s, o)| s == &device.serial && o == &origin)
                    {
                        continue;
                    }
                    if let Ok(Some(package)) = usb::find_installed_package(&device.serial).await {
                        let url = {
                            let mut inner = core.inner.lock().unwrap();
                            let (token, _) = inner.auth.invite(remote_auth::now());
                            inner.auth.pairing.as_mut().unwrap().tunnel = true;
                            inner.pushed_tunnel = Some((device.serial.clone(), origin.clone()));
                            format!("{origin}/#pair={token}")
                        };
                        if usb::open(&device.serial, package, &url).await.is_ok() {
                            publish(app, &core);
                        }
                        break;
                    }
                }
            }
        }
    }
    if let Some(device) = current {
        let Ok(attached) = usb::devices().await else {
            return;
        };
        let online = attached
            .iter()
            .any(|d| d.serial == device.serial && d.authorized);
        if !online {
            take_usb(&core);
            publish(app, &core);
        } else if !usb::tunnel_active(&device.serial).await {
            let _ = usb::connect(&device.serial).await;
        }
        return;
    }
    if !has_paired_usb || paused || usb::executable().is_none() {
        return;
    }
    let Ok(attached) = usb::devices().await else {
        return;
    };
    for device in attached.into_iter().filter(|d| d.authorized) {
        if matches!(
            usb::find_installed_package(&device.serial).await,
            Ok(Some(_))
        ) && start_usb_listener(app, &core, device).await.is_ok()
        {
            publish(app, &core);
            break;
        }
    }
}

#[tauri::command]
pub async fn remote_usb_devices() -> Result<Vec<usb::Device>, String> {
    usb::devices().await
}

#[tauri::command]
pub async fn remote_usb_disconnect(app: AppHandle) -> Status {
    let core = app.state::<RemoteState>().0.clone();
    let _operation = core.operation.lock().await;
    core.inner.lock().unwrap().usb_paused = true;
    if let Some(device) = take_usb(&core) {
        usb::disconnect(&device.serial).await;
    }
    publish(&app, &core);
    status(&core)
}

#[tauri::command]
pub async fn remote_usb_connect(app: AppHandle, serial: String) -> Result<Status, String> {
    let core = app.state::<RemoteState>().0.clone();
    let _operation = core.operation.lock().await;
    core.inner.lock().unwrap().usb_paused = false;
    let (device, package) = usb::require_phone(&serial).await?;
    let current = core
        .inner
        .lock()
        .unwrap()
        .usb
        .as_ref()
        .map(|link| link.device.serial.clone());
    if current.as_ref().is_some_and(|s| s != &serial) {
        return Err("Disconnect the current USB phone before connecting another.".into());
    }
    if current.is_none() {
        start_usb_listener(&app, &core, device).await?;
    } else {
        usb::connect(&serial).await?;
    }
    let url = {
        let mut inner = core.inner.lock().unwrap();
        let (token, _) = inner.auth.invite(remote_auth::now());
        inner.auth.pairing.as_mut().unwrap().usb = true;
        format!("{}/#pair={token}", usb::ORIGIN)
    };
    if let Err(error) = usb::open(&serial, package, &url).await {
        take_usb(&core);
        usb::disconnect(&serial).await;
        publish(&app, &core);
        return Err(error);
    }
    publish(&app, &core);
    Ok(status(&core))
}

async fn ensure_lan_locked(app: &AppHandle, core: &Arc<Core>) -> Result<String, String> {
    let ip = lan::local_ipv4().ok_or_else(|| {
        let info = lan::status();
        core.inner.lock().unwrap().lan_status = info.clone();
        info.message
    })?;
    if let Some(origin) = core
        .inner
        .lock()
        .unwrap()
        .lan
        .as_ref()
        .filter(|link| link.ip == ip)
        .map(|link| link.origin.clone())
    {
        return Ok(origin);
    }
    shutdown_lan(core);
    if let Err(error) = start_lan_listener(app, core, ip).await {
        core.inner.lock().unwrap().lan_error = Some(error.clone());
        publish(app, core);
        return Err(error);
    }
    {
        let mut inner = core.inner.lock().unwrap();
        inner.auth.saved.lan_enabled = true;
        if let Err(error) = core.persist(&inner.auth.saved) {
            inner.auth.saved.lan_enabled = false;
            drop(inner);
            shutdown_lan(core);
            publish(app, core);
            return Err(error);
        }
    }
    Ok(lan::origin(ip))
}

#[tauri::command]
pub async fn remote_usb_pair_lan(app: AppHandle, serial: String) -> Result<Status, String> {
    let core = app.state::<RemoteState>().0.clone();
    let _operation = core.operation.lock().await;
    let (_device, package) = usb::require_phone(&serial).await?;
    let origin = ensure_lan_locked(&app, &core).await?;
    // Hand off from USB-only loopback to Wi-Fi so unplugging USB keeps working seamlessly.
    core.inner.lock().unwrap().usb_paused = true;
    if let Some(prev) = take_usb(&core) {
        usb::disconnect(&prev.serial).await;
    } else {
        usb::disconnect(&serial).await;
    }
    let url = {
        let mut inner = core.inner.lock().unwrap();
        let (token, _) = inner.auth.invite(remote_auth::now());
        inner.auth.pairing.as_mut().unwrap().lan = true;
        format!("{origin}/#pair={token}")
    };
    if let Err(error) = usb::open(&serial, package, &url).await {
        publish(&app, &core);
        return Err(error);
    }
    publish(&app, &core);
    Ok(status(&core))
}

#[tauri::command]
pub async fn remote_usb_pair_anywhere(app: AppHandle, serial: String) -> Result<Status, String> {
    let core = app.state::<RemoteState>().0.clone();
    let _operation = core.operation.lock().await;
    core.inner.lock().unwrap().usb_paused = false;
    let (_device, package) = usb::require_phone(&serial).await?;
    let origin = ensure_tunnel_locked(&app, &core).await?;
    let url = {
        let mut inner = core.inner.lock().unwrap();
        let (token, _) = inner.auth.invite(remote_auth::now());
        inner.auth.pairing.as_mut().unwrap().tunnel = true;
        inner.pushed_tunnel = Some((serial.clone(), origin.clone()));
        format!("{origin}/#pair={token}")
    };
    if let Err(error) = usb::open(&serial, package, &url).await {
        let mut inner = core.inner.lock().unwrap();
        inner.pushed_tunnel = None;
        drop(inner);
        publish(&app, &core);
        return Err(error);
    }
    publish(&app, &core);
    Ok(status(&core))
}

async fn start_lan_listener(
    app: &AppHandle,
    core: &Arc<Core>,
    ip: std::net::Ipv4Addr,
) -> Result<(), String> {
    if app.asset_resolver().get("remote.html".into()).is_none() {
        return Err("Build the phone interface and restart VelumCode.".into());
    }
    let listener = tokio::net::TcpListener::bind((ip, lan::PORT))
        .await
        .map_err(|_| {
            "Local network port 43828 is in use. Close the other app using that port and try again."
        })?;
    let origin = lan::origin(ip);
    let (stop, stopped) = oneshot::channel();
    {
        let mut inner = core.inner.lock().unwrap();
        inner.lan = Some(LanLink {
            ip,
            origin,
            _stop: stop,
        });
        inner.lan_status = lan::status();
        inner.lan_error = None;
    }
    let web = WebState {
        core: core.clone(),
        app: Some(app.clone()),
        transport: Transport::Lan,
    };
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = axum::serve(listener, router(web))
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await
        {
            let core = &handle.state::<RemoteState>().0;
            shutdown_lan(core);
            core.inner.lock().unwrap().lan_error = Some(format!("Local network stopped: {error}"));
            publish(&handle, core);
        }
    });
    Ok(())
}

async fn maintain_lan(app: &AppHandle) {
    let Some(state) = app.try_state::<RemoteState>() else {
        return;
    };
    let core = state.0.clone();
    let Ok(_operation) = core.operation.try_lock() else {
        return;
    };
    let (want, current_ip) = {
        let inner = core.inner.lock().unwrap();
        (
            inner.auth.saved.lan_enabled,
            inner.lan.as_ref().map(|link| link.ip),
        )
    };
    let detected = lan::local_ipv4();
    if !want {
        let fresh = lan::status();
        let changed = {
            let mut inner = core.inner.lock().unwrap();
            let diff = inner.lan_status.ip != fresh.ip;
            inner.lan_status = fresh;
            diff
        };
        if changed {
            publish(app, &core);
        }
        return;
    }
    if current_ip == detected && detected.is_some() {
        return;
    }
    shutdown_lan(&core);
    if let Some(ip) = detected {
        if let Err(error) = start_lan_listener(app, &core, ip).await {
            core.inner.lock().unwrap().lan_error = Some(error);
        }
    } else {
        let mut inner = core.inner.lock().unwrap();
        inner.lan_status = lan::status();
        inner.lan_error = Some("Local Wi-Fi disconnected. Reconnect to your network.".into());
    }
    publish(app, &core);
}

#[tauri::command]
pub fn remote_lan_check(app: AppHandle) -> Status {
    let core = &app.state::<RemoteState>().0;
    core.inner.lock().unwrap().lan_status = lan::status();
    publish(&app, core);
    status(core)
}

#[tauri::command]
pub async fn remote_lan_enable(app: AppHandle, enabled: bool) -> Result<Status, String> {
    let core = app.state::<RemoteState>().0.clone();
    let _operation = core.operation.lock().await;
    if !enabled {
        shutdown_lan(&core);
        let mut inner = core.inner.lock().unwrap();
        inner.auth.saved.lan_enabled = false;
        inner.lan_error = None;
        inner.lan_status = lan::status();
        core.persist(&inner.auth.saved)?;
        drop(inner);
        publish(&app, &core);
        return Ok(status(&core));
    }
    ensure_lan_locked(&app, &core).await?;
    publish(&app, &core);
    Ok(status(&core))
}

#[tauri::command]
pub fn remote_lan_pair(app: AppHandle) -> Result<Invitation, String> {
    let core = &app.state::<RemoteState>().0;
    let mut inner = core.inner.lock().unwrap();
    let origin = inner
        .lan
        .as_ref()
        .map(|link| link.origin.clone())
        .ok_or("Enable local Wi-Fi access first.")?;
    let (token, code) = inner.auth.invite(remote_auth::now());
    inner.auth.pairing.as_mut().unwrap().lan = true;
    let url = format!("{origin}/#pair={token}");
    let qr = qrcode::QrCode::new(url.as_bytes()).map_err(|e| e.to_string())?;
    let svg = qr
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(256, 256)
        .build();
    let invitation = Invitation {
        url,
        svg,
        code,
        expires_at: remote_auth::now() + remote_auth::PAIR_SECONDS,
    };
    drop(inner);
    publish(&app, core);
    Ok(invitation)
}

async fn ensure_tunnel_locked(app: &AppHandle, core: &Arc<Core>) -> Result<String, String> {
    if let Some(origin) = core
        .inner
        .lock()
        .unwrap()
        .tunnel
        .as_ref()
        .map(|link| link.origin.clone())
    {
        return Ok(origin);
    }
    if app.asset_resolver().get("remote.html".into()).is_none() {
        return Err(
            "The phone interface is missing. Build the frontend and restart VelumCode.".into(),
        );
    }
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let (child, origin) = match tunnel::start(port).await {
        Ok(ok) => ok,
        Err(error) => {
            let mut inner = core.inner.lock().unwrap();
            inner.tunnel_status = tunnel::status();
            inner.tunnel_error = Some(error.clone());
            drop(inner);
            publish(app, core);
            return Err(error);
        }
    };
    let (stop, stopped) = oneshot::channel();
    {
        let mut inner = core.inner.lock().unwrap();
        inner.auth.saved.tunnel_enabled = true;
        if let Err(error) = core.persist(&inner.auth.saved) {
            inner.auth.saved.tunnel_enabled = false;
            drop(inner);
            let mut child = child;
            let _ = child.start_kill();
            return Err(error);
        }
        inner.tunnel = Some(TunnelLink {
            origin: origin.clone(),
            _stop: stop,
            process: Some(child),
        });
        inner.tunnel_status = tunnel::status();
        inner.tunnel_error = None;
    }
    let web = WebState {
        core: core.clone(),
        app: Some(app.clone()),
        transport: Transport::Tunnel,
    };
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = axum::serve(listener, router(web))
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await
        {
            let core = &handle.state::<RemoteState>().0;
            shutdown_tunnel(core);
            core.inner.lock().unwrap().tunnel_error =
                Some(format!("Anywhere tunnel stopped: {error}"));
            publish(&handle, core);
        }
    });
    Ok(origin)
}

#[tauri::command]
pub async fn remote_tunnel_enable(app: AppHandle, enabled: bool) -> Result<Status, String> {
    let core = app.state::<RemoteState>().0.clone();
    let _operation = core.operation.lock().await;
    if !enabled {
        shutdown_tunnel(&core);
        let mut inner = core.inner.lock().unwrap();
        inner.auth.saved.tunnel_enabled = false;
        inner.tunnel_error = None;
        inner.pushed_tunnel = None;
        inner.tunnel_status = tunnel::status();
        core.persist(&inner.auth.saved)?;
        drop(inner);
        publish(&app, &core);
        return Ok(status(&core));
    }
    ensure_tunnel_locked(&app, &core).await?;
    publish(&app, &core);
    Ok(status(&core))
}

#[tauri::command]
pub fn remote_tunnel_pair(app: AppHandle) -> Result<Invitation, String> {
    let core = &app.state::<RemoteState>().0;
    let mut inner = core.inner.lock().unwrap();
    let origin = inner
        .tunnel
        .as_ref()
        .map(|link| link.origin.clone())
        .ok_or("Enable Anywhere access first.")?;
    let (token, code) = inner.auth.invite(remote_auth::now());
    inner.auth.pairing.as_mut().unwrap().tunnel = true;
    let url = format!("{origin}/#pair={token}");
    let qr = qrcode::QrCode::new(url.as_bytes()).map_err(|e| e.to_string())?;
    let svg = qr
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(256, 256)
        .build();
    let invitation = Invitation {
        url,
        svg,
        code,
        expires_at: remote_auth::now() + remote_auth::PAIR_SECONDS,
    };
    drop(inner);
    publish(&app, core);
    Ok(invitation)
}

#[tauri::command]
pub fn remote_status(state: tauri::State<RemoteState>) -> Status {
    status(&state.0)
}

#[tauri::command]
pub async fn remote_check_tailscale(app: AppHandle) -> Status {
    let info = tailscale::status().await;
    let core = &app.state::<RemoteState>().0;
    core.inner.lock().unwrap().tailscale = info;
    publish(&app, core);
    status(core)
}

#[tauri::command]
pub async fn remote_enable(app: AppHandle, enabled: bool) -> Result<Status, String> {
    let core = app.state::<RemoteState>().0.clone();
    let _operation = core.operation.lock().await;
    if !enabled {
        shutdown_tailscale(&app);
        let mut inner = core.inner.lock().unwrap();
        inner.auth.saved.enabled = false;
        inner.error = None;
        core.persist(&inner.auth.saved)?;
        drop(inner);
        publish(&app, &core);
        return Ok(status(&core));
    }
    if core.inner.lock().unwrap().origin.is_some() {
        return Ok(status(&core));
    }
    let result = start(&app, &core).await;
    if let Err(error) = &result {
        core.inner.lock().unwrap().error = Some(error.clone());
    }
    publish(&app, &core);
    result.map(|()| status(&core))
}

async fn start(app: &AppHandle, core: &Arc<Core>) -> Result<(), String> {
    let info = tailscale::status().await;
    core.inner.lock().unwrap().tailscale = info.clone();
    if !info.connected {
        return Err(info.message);
    }
    let hostname = info
        .hostname
        .ok_or("Enable MagicDNS in Tailscale, then try again.")?;
    if !hostname.ends_with(".ts.net")
        || !hostname
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    {
        return Err("Tailscale did not provide a valid private DNS name.".into());
    }
    if app.asset_resolver().get("remote.html".into()).is_none() {
        return Err(
            "The phone interface is missing. Build the frontend and restart VelumCode.".into(),
        );
    }
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let child = tailscale::start(port).await?;
    let origin = format!("https://{hostname}:{}", tailscale::HTTPS_PORT);
    let (stop, stopped) = oneshot::channel();
    {
        let mut inner = core.inner.lock().unwrap();
        inner.auth.saved.enabled = true;
        if let Err(error) = core.persist(&inner.auth.saved) {
            inner.auth.saved.enabled = false;
            return Err(error);
        }
        inner.origin = Some(origin);
        inner.serve = Some(child);
        inner.server = Some(stop);
        inner.error = None;
    }
    let web = WebState {
        core: core.clone(),
        app: Some(app.clone()),
        transport: Transport::Tailscale,
    };
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = axum::serve(listener, router(web))
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await
        {
            let core = &handle.state::<RemoteState>().0;
            shutdown_tailscale(&handle);
            core.inner.lock().unwrap().error = Some(format!("Remote access stopped: {error}"));
            publish(&handle, core);
        }
    });
    Ok(())
}

#[derive(Serialize)]
pub struct Invitation {
    url: String,
    svg: String,
    code: String,
    expires_at: u64,
}

#[tauri::command]
pub fn remote_pair(app: AppHandle) -> Result<Invitation, String> {
    let core = &app.state::<RemoteState>().0;
    let mut inner = core.inner.lock().unwrap();
    let origin = inner.origin.clone().ok_or("Enable remote access first.")?;
    let (token, code) = inner.auth.invite(remote_auth::now());
    let url = format!("{origin}/#pair={token}");
    let qr = qrcode::QrCode::new(url.as_bytes()).map_err(|e| e.to_string())?;
    let svg = qr
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(256, 256)
        .build();
    let invitation = Invitation {
        url,
        svg,
        code,
        expires_at: remote_auth::now() + remote_auth::PAIR_SECONDS,
    };
    drop(inner);
    publish(&app, core);
    Ok(invitation)
}

#[tauri::command]
pub fn remote_approve(app: AppHandle, code: String, control: bool) -> Result<(), String> {
    let core = &app.state::<RemoteState>().0;
    let mut inner = core.inner.lock().unwrap();
    inner.auth.approve(&code, control, remote_auth::now())?;
    if let Err(error) = core.persist(&inner.auth.saved) {
        if let Some(device) = inner.auth.pairing.as_mut().and_then(|p| p.device.take()) {
            inner.auth.saved.devices.retain(|d| d.id != device.id);
        }
        return Err(error);
    }
    drop(inner);
    publish(&app, core);
    Ok(())
}

#[tauri::command]
pub fn remote_cancel_pairing(app: AppHandle) {
    let core = &app.state::<RemoteState>().0;
    core.inner.lock().unwrap().auth.pairing = None;
    publish(&app, core);
}

#[tauri::command]
pub fn remote_revoke(app: AppHandle, id: String) -> Result<(), String> {
    let core = &app.state::<RemoteState>().0;
    let mut inner = core.inner.lock().unwrap();
    inner.auth.saved.devices.retain(|d| d.id != id);
    // A consumed pairing must never re-issue a revoked cookie.
    if inner
        .auth
        .pairing
        .as_ref()
        .is_some_and(|p| p.device.as_ref().is_some_and(|d| d.id == id))
    {
        inner.auth.pairing = None;
    }
    let result = core.persist(&inner.auth.saved);
    drop(inner);
    publish(&app, core);
    result
}

fn router(state: WebState) -> Router {
    Router::new()
        .route("/api/me", get(me))
        .route("/api/logout", post(logout))
        .route("/api/pair/claim", post(claim))
        .route("/api/pair/finish", post(finish))
        .route("/api/sessions", get(sessions))
        .route("/api/sessions/new", post(new_session))
        .route("/api/projects", get(projects))
        .route("/api/sessions/{id}", get(replay))
        .route("/api/sessions/{id}/send", post(send))
        .route("/api/sessions/{id}/respond", post(respond))
        .route("/api/sessions/{id}/queue", post(queue))
        .route("/api/sessions/{id}/stop", post(stop))
        .route("/api/sessions/{id}/close", post(close_session))
        .route("/api/sessions/{id}/options", post(configure))
        .route("/api/sessions/{id}/permissions", post(set_permissions))
        .route(
            "/api/sessions/{id}/attach",
            post(attach).layer(DefaultBodyLimit::max(14 * 1024 * 1024)),
        )
        .route("/api/sessions/{id}/git", get(git_context))
        .route("/api/sessions/{id}/git/state", get(git_workstation_state))
        .route("/api/sessions/{id}/git/diff", post(git_workstation_diff))
        .route(
            "/api/sessions/{id}/git/action",
            post(git_workstation_action),
        )
        .route(
            "/api/sessions/{id}/terminal",
            get(terminal_poll).post(terminal_action),
        )
        .route(
            "/api/sessions/{id}/skills",
            get(session_skills_get).post(session_skills_action),
        )
        .route("/api/sessions/{id}/memory", post(memory_request))
        .route("/api/sessions/{id}/kanban", post(kanban_request))
        .route("/api/bots", post(bots_request))
        .route("/api/sessions/{id}/bots/{bot}/memory", post(bot_memory))
        .route("/api/sessions/{id}/bots/{bot}/chat", post(bot_chat))
        .route("/api/sessions/{id}/automation", post(automation_request))
        .route("/api/sessions/{id}/diagnostics", get(diagnostics))
        .route("/api/providers/auth", get(providers_auth))
        .route("/api/providers/auth/action", post(providers_auth_action))
        .route("/api/swarm/enable", post(swarm_enable))
        .route("/api/updates", get(updates_get).post(updates_action))
        .route("/api/providers/{provider}/models", get(models))
        .route("/api/events", get(events))
        .fallback(asset)
        .layer(DefaultBodyLimit::max(256 * 1024))
        .layer(middleware::from_fn_with_state(state.clone(), boundary))
        .with_state(state)
}

async fn boundary(
    State(state): State<WebState>,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    let origin = state.origin(&state.core.inner.lock().unwrap());
    let Some(origin) = origin else {
        return (StatusCode::SERVICE_UNAVAILABLE, "Remote access is off.").into_response();
    };
    let headers = request.headers();
    let host = headers.get("host").and_then(|h| h.to_str().ok());
    if host != origin.split_once("://").map(|(_, host)| host) {
        return (StatusCode::FORBIDDEN, "Unrecognized host.").into_response();
    }
    let supplied_origin = headers.get("origin").and_then(|h| h.to_str().ok());
    if supplied_origin.is_some_and(|o| o != origin) {
        return (StatusCode::FORBIDDEN, "Unrecognized origin.").into_response();
    }
    if request.method() != Method::GET
        && request.method() != Method::HEAD
        && (supplied_origin != Some(origin.as_str())
            || headers.get("x-muse-request").and_then(|h| h.to_str().ok()) != Some("1"))
    {
        return (StatusCode::FORBIDDEN, "Use the VelumCode phone interface.").into_response();
    }
    let mut response = next.run(request).await;
    for (key, value) in [
        ("cache-control", "no-store"), ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"), ("x-frame-options", "DENY"),
        ("content-security-policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"),
        ("permissions-policy", "camera=(), microphone=(), geolocation=()"),
    ] { response.headers_mut().insert(key, HeaderValue::from_static(value)); }
    response
}

fn credential(headers: &HeaderMap, transport: Transport) -> Option<&str> {
    headers
        .get("cookie")?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|part| {
            let (name, value) = part.trim().split_once('=')?;
            (name == transport.cookie_name()).then_some(value)
        })
}
fn authenticate(state: &WebState, headers: &HeaderMap, control: bool) -> Result<Device, ApiError> {
    let inner = state.core.inner.lock().unwrap();
    if state.origin(&inner).is_none() {
        return Err(unauthorized());
    }
    let device = inner
        .auth
        .authenticate(
            credential(headers, state.transport).unwrap_or_default(),
            remote_auth::now(),
        )
        .filter(|device| Transport::of_device(device) == state.transport)
        .ok_or_else(unauthorized)?;
    if control && !device.control {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "This phone has view-only access.".into(),
        ));
    }
    Ok(device)
}

async fn me(State(state): State<WebState>, headers: HeaderMap) -> ApiResult {
    let device = authenticate(&state, &headers, false)?;
    let computer = {
        let inner = state.core.inner.lock().unwrap();
        match state.transport {
            Transport::Lan => inner.lan.as_ref().map(|link| link.ip.to_string()),
            Transport::Tunnel => inner
                .tunnel
                .as_ref()
                .and_then(|link| link.origin.strip_prefix("https://").map(str::to_owned)),
            _ => inner.tailscale.hostname.clone(),
        }
    };
    Ok(Json(
        json!({"device": device.public(), "computer": computer}),
    ))
}

#[derive(Deserialize)]
struct Claim {
    invitation: String,
    claim: String,
    name: String,
}
async fn claim(State(state): State<WebState>, Json(body): Json<Claim>) -> ApiResult {
    if !state
        .core
        .inner
        .lock()
        .unwrap()
        .auth
        .pairing
        .as_ref()
        .is_some_and(|pair| Transport::of_pairing(pair) == state.transport)
    {
        return Err(bad(
            "Start pairing again using this connection on your desktop.",
        ));
    }
    let pending = state
        .core
        .inner
        .lock()
        .unwrap()
        .auth
        .claim(
            &body.invitation,
            &body.claim,
            &body.name,
            remote_auth::now(),
        )
        .map_err(bad)?;
    if let Some(app) = &state.app {
        publish(app, &state.core);
    }
    Ok(Json(json!({"pending": pending})))
}

#[derive(Deserialize)]
struct Finish {
    claim: String,
}
async fn finish(
    State(state): State<WebState>,
    Json(body): Json<Finish>,
) -> Result<Response, ApiError> {
    let inner = state.core.inner.lock().unwrap();
    if !inner
        .auth
        .pairing
        .as_ref()
        .is_some_and(|pair| Transport::of_pairing(pair) == state.transport)
    {
        return Err(bad(
            "Start pairing again using this connection on your desktop.",
        ));
    }
    let paired = inner
        .auth
        .finish(&body.claim, remote_auth::now())
        .map_err(bad)?;
    let Some((device, token)) = paired else {
        return Ok(Json(
            json!({"status": "pending", "pending": inner.auth.pending(remote_auth::now())}),
        )
        .into_response());
    };
    let mut response = Json(json!({"status": "paired", "device": device.public()})).into_response();
    response.headers_mut().insert(
        "set-cookie",
        HeaderValue::from_str(
            &state.cookie(token, device.expires_at.saturating_sub(remote_auth::now())),
        )
        .map_err(|_| bad("Invalid login."))?,
    );
    Ok(response)
}

async fn logout(State(state): State<WebState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let device = authenticate(&state, &headers, false)?;
    {
        let mut inner = state.core.inner.lock().unwrap();
        inner.auth.saved.devices.retain(|d| d.id != device.id);
        state.core.persist(&inner.auth.saved).map_err(bad)?;
    }
    if let Some(app) = &state.app {
        publish(app, &state.core);
    }
    let mut response = Json(json!({"ok":true})).into_response();
    response.headers_mut().insert(
        "set-cookie",
        HeaderValue::from_str(&state.cookie("", 0)).map_err(|_| bad("Invalid login."))?,
    );
    Ok(response)
}

async fn sessions(State(state): State<WebState>, headers: HeaderMap) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state
        .app
        .as_ref()
        .ok_or_else(|| bad("Desktop unavailable."))?;
    Ok(Json(
        json!({"sessions": app.state::<SessionLog>().summaries()}),
    ))
}

fn user_home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)
        .and_then(|p| p.canonicalize().ok())
        .filter(|p| p.is_dir())
}

fn strip_verbatim(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        raw.into_owned()
    }
}

fn path_key(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}

fn folder_name(path: &std::path::Path) -> String {
    path.file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| strip_verbatim(path))
}

fn clean_existing_dir(raw: &str) -> Option<std::path::PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return None;
    }
    let canon = std::path::PathBuf::from(trimmed).canonicalize().ok()?;
    canon.is_dir().then_some(canon)
}

fn allowed_browse_roots(app: &tauri::AppHandle) -> Vec<std::path::PathBuf> {
    let mut roots = Vec::new();
    if let Some(home) = user_home_dir() {
        roots.push(home);
    }
    for s in app.state::<SessionLog>().summaries() {
        if let Some(canon) = clean_existing_dir(&s.workspace) {
            if !roots.iter().any(|r| canon.starts_with(r)) {
                roots.push(
                    canon
                        .parent()
                        .map(std::path::Path::to_path_buf)
                        .unwrap_or(canon),
                );
            }
        }
    }
    roots
}

fn path_within_roots(candidate: &std::path::Path, roots: &[std::path::PathBuf]) -> bool {
    roots.iter().any(|root| candidate.starts_with(root))
}

#[derive(Default, Deserialize)]
struct ProjectsQuery {
    #[serde(default)]
    path: Option<String>,
}

async fn projects(
    State(state): State<WebState>,
    headers: HeaderMap,
    Query(query): Query<ProjectsQuery>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state
        .app
        .as_ref()
        .ok_or_else(|| bad("Desktop unavailable."))?
        .clone();
    let requested = query.path;
    let payload = tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let mut active_counts: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        let mut seen = std::collections::HashSet::new();
        let mut recent: Vec<Value> = Vec::new();

        let summaries = app.state::<SessionLog>().summaries();
        for s in &summaries {
            if let Some(canon) = clean_existing_dir(&s.workspace) {
                let display = strip_verbatim(&canon);
                *active_counts.entry(path_key(&display)).or_insert(0) += 1;
            }
        }

        let mut push_recent = |canon: std::path::PathBuf| -> usize {
            if recent.len() >= 24 {
                return recent.len();
            }
            let display = strip_verbatim(&canon);
            let key = path_key(&display);
            if !seen.insert(key.clone()) {
                return recent.len();
            }
            let active = active_counts.get(&key).copied().unwrap_or(0);
            let is_git = canon.join(".git").exists();
            let parent = canon.parent().map(strip_verbatim).unwrap_or_default();
            recent.push(json!({
                "path": display,
                "name": folder_name(&canon),
                "parent": parent,
                "is_git": is_git,
                "active_sessions": active,
            }));
            recent.len()
        };

        for s in &summaries {
            if let Some(canon) = clean_existing_dir(&s.workspace) {
                push_recent(canon);
            }
        }
        for ws in app
            .state::<crate::history::HistoryState>()
            .recent_workspaces()
        {
            if let Some(canon) = clean_existing_dir(&ws) {
                push_recent(canon);
            }
        }
        for job in app.state::<crate::automation::Store>().view().snapshot.jobs {
            if let Some(canon) = clean_existing_dir(&job.workspace) {
                push_recent(canon);
            }
        }

        let mut quick_roots: Vec<Value> = Vec::new();
        let mut seen_roots = std::collections::HashSet::new();
        let mut add_root = |label: &str, dir: std::path::PathBuf| {
            if let Ok(canon) = dir.canonicalize() {
                if canon.is_dir() {
                    let display = strip_verbatim(&canon);
                    if seen_roots.insert(path_key(&display)) {
                        quick_roots.push(json!({ "name": label, "path": display }));
                    }
                }
            }
        };
        if let Some(home) = user_home_dir() {
            for (label, rel) in [
                ("OneDrive Desktop", "OneDrive/Desktop"),
                ("Desktop", "Desktop"),
                ("Projects", "Projects"),
                ("Repos", "source/repos"),
                ("Documents", "Documents"),
            ] {
                let candidate = home.join(rel);
                if candidate.is_dir() {
                    add_root(label, candidate.clone());
                    // Discover immediate git repositories as convenient recent shortcuts.
                    if let Ok(entries) = std::fs::read_dir(&candidate) {
                        for entry in entries.flatten().take(40) {
                            let p = entry.path();
                            if p.is_dir() && p.join(".git").exists() {
                                if let Ok(canon) = p.canonicalize() {
                                    if push_recent(canon) >= 24 {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
            add_root("Home", home);
        }

        let roots = allowed_browse_roots(&app);
        let mut current_path: Option<String> = None;
        let mut parent_path: Option<String> = None;
        let mut folders: Vec<Value> = Vec::new();

        if let Some(raw_path) = requested
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let canon = clean_existing_dir(raw_path)
                .ok_or_else(|| "Folder was not found on your desktop.".to_string())?;
            if !path_within_roots(&canon, &roots) {
                return Err("Folder browsing is limited to your user project folders.".into());
            }
            current_path = Some(strip_verbatim(&canon));
            if let Some(parent) = canon.parent() {
                if let Ok(p_canon) = parent.canonicalize() {
                    if path_within_roots(&p_canon, &roots) && p_canon != canon {
                        parent_path = Some(strip_verbatim(&p_canon));
                    }
                }
            }
            let skip = [
                "node_modules",
                "target",
                "appdata",
                "$recycle.bin",
                "system volume information",
                "__pycache__",
                "dist",
                "build",
            ];
            let mut found: Vec<(bool, String, Value)> = Vec::new();
            if let Ok(entries) = std::fs::read_dir(&canon) {
                for entry in entries.flatten() {
                    let Ok(ft) = entry.file_type() else { continue };
                    if !ft.is_dir() || ft.is_symlink() {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name.starts_with('.') || skip.contains(&name.to_lowercase().as_str()) {
                        continue;
                    }
                    let Ok(child_canon) = entry.path().canonicalize() else {
                        continue;
                    };
                    if !path_within_roots(&child_canon, &roots) {
                        continue;
                    }
                    let display = strip_verbatim(&child_canon);
                    let is_git = child_canon.join(".git").exists();
                    let active = active_counts.get(&path_key(&display)).copied().unwrap_or(0);
                    found.push((
                        !is_git,
                        name.to_lowercase(),
                        json!({
                            "path": display,
                            "name": name,
                            "is_git": is_git,
                            "active_sessions": active,
                        }),
                    ));
                    if found.len() >= 120 {
                        break;
                    }
                }
            }
            found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            folders = found.into_iter().map(|(_, _, v)| v).collect();
        }

        Ok(json!({
            "recent": recent,
            "roots": quick_roots,
            "current_path": current_path,
            "parent_path": parent_path,
            "folders": folders,
        }))
    })
    .await
    .map_err(|e| bad(e.to_string()))?
    .map_err(bad)?;
    Ok(Json(payload))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewSessionRequest {
    workspace: String,
    #[serde(default)]
    provider: Option<crate::providers::Provider>,
    #[serde(default)]
    bot_id: Option<String>,
}

async fn new_session(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(body): Json<NewSessionRequest>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state
        .app
        .as_ref()
        .ok_or_else(|| bad("Desktop unavailable."))?;
    let canon = clean_existing_dir(&body.workspace)
        .ok_or_else(|| bad("Choose an existing project folder on your desktop."))?;
    let roots = allowed_browse_roots(app);
    if !path_within_roots(&canon, &roots) {
        return Err(bad(
            "Choose a project folder inside your user directory or an open workspace.",
        ));
    }
    let workspace = strip_verbatim(&canon);

    let sessions = app.state::<SessionLog>().summaries();
    if sessions.len() >= 32 {
        return Err(bad(
            "Close a desktop conversation before starting another one.",
        ));
    }

    let bot_profile = if let Some(bot_id) = body
        .bot_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let profile = app.state::<crate::bots::Store>().get(bot_id).map_err(bad)?;
        if !profile.enabled {
            return Err(bad("This bot is disabled."));
        }
        Some(profile)
    } else {
        None
    };

    let provider = bot_profile
        .as_ref()
        .map(|p| p.provider)
        .or(body.provider)
        .unwrap_or(crate::providers::Provider::Muse);

    let tab = uuid::Uuid::new_v4().to_string();
    app.emit(
        "remote-chat-open",
        json!({
            "tab_id": tab,
            "workspace": workspace,
            "provider": provider,
            "bot": bot_profile,
        }),
    )
    .map_err(|e| bad(e.to_string()))?;

    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if let Some(session) = app
            .state::<SessionLog>()
            .summaries()
            .into_iter()
            .find(|s| s.id.starts_with(&format!("{tab}-agent-")))
        {
            return Ok(Json(json!({"id": session.id})));
        }
    }
    Err(bad("The desktop has not opened the new conversation yet. Check Velum on your desktop before trying again."))
}

#[derive(Deserialize)]
struct Cursor {
    #[serde(default)]
    after: u64,
}
async fn replay(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(cursor): Query<Cursor>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state
        .app
        .as_ref()
        .ok_or_else(|| bad("Desktop unavailable."))?;
    let replay = app
        .state::<SessionLog>()
        .replay(&id, cursor.after)
        .ok_or(ApiError(
            StatusCode::NOT_FOUND,
            "This conversation was closed on the desktop.".into(),
        ))?;
    let mut value = json!(replay);
    value["interactions"] = json!(runner::interactions_snapshot(app, &id).map_err(bad)?);
    Ok(Json(value))
}

async fn respond(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(decision): Json<crate::interactions::Decision>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state
        .app
        .as_ref()
        .ok_or_else(|| bad("Desktop unavailable."))?;
    let snapshot = runner::respond_interaction(app, &id, decision, "phone")
        .map_err(|message| ApiError(StatusCode::CONFLICT, message))?;
    Ok(Json(json!(snapshot)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prompt {
    prompt: String,
}
async fn send(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Prompt>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    if body.prompt.trim().is_empty() || body.prompt.chars().count() > 16_000 {
        return Err(bad("Enter a message of up to 16,000 characters."));
    }
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let yolo = runner::session_yolo(&app, &id);
    let result = tauri::async_runtime::spawn_blocking(move || {
        runner::agent_send(
            app.clone(),
            app.state::<runner::AgentState>(),
            id,
            body.prompt,
            yolo,
            Some(true),
        )
    })
    .await
    .map_err(|e| bad(e.to_string()))?
    .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    Ok(Json(json!(result)))
}

async fn queue(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(request): Json<crate::message_queue::Request>,
) -> ApiResult {
    authenticate(
        &state,
        &headers,
        !matches!(request, crate::message_queue::Request::Load {}),
    )?;
    if let crate::message_queue::Request::Edit { prompt, .. } = &request {
        if prompt.trim().is_empty() || prompt.chars().count() > 16_000 {
            return Err(bad("Enter a message of up to 16,000 characters."));
        }
    }
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    session_workspace(&app, &id)?;
    let result =
        tauri::async_runtime::spawn_blocking(move || runner::queue_request(&app, &id, request))
            .await
            .map_err(|e| bad(e.to_string()))?
            .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    Ok(Json(json!(result)))
}

#[derive(Default, Deserialize)]
struct ModelQuery {
    #[serde(default)]
    refresh: bool,
}
async fn models(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(provider): Path<crate::providers::Provider>,
    Query(query): Query<ModelQuery>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let catalog = tauri::async_runtime::spawn_blocking(move || {
        crate::provider_models::catalog(provider, query.refresh)
    })
    .await
    .map_err(|e| bad(e.to_string()))?;
    Ok(Json(json!(catalog)))
}
async fn configure(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(options): Json<crate::provider_models::RunOptions>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    runner::configure_session(
        &app,
        &app.state::<runner::AgentState>(),
        &id,
        options,
        false,
    )
    .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    Ok(Json(json!({"ok":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PermissionsRequest {
    yolo: bool,
}
async fn set_permissions(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<PermissionsRequest>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let result = runner::agent_set_permissions(
        app.clone(),
        app.state::<runner::AgentState>(),
        id,
        body.yolo,
    )
    .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AttachRequest {
    name: String,
    data_base64: String,
}
async fn attach(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<AttachRequest>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    if body.name.trim().is_empty() || body.name.len() > 200 {
        return Err(bad("Choose a valid image filename."));
    }
    let valid_prefix = body.data_base64.starts_with("data:image/png;base64,")
        || body.data_base64.starts_with("data:image/jpeg;base64,")
        || body.data_base64.starts_with("data:image/webp;base64,")
        || body.data_base64.starts_with("data:image/gif;base64,");
    if !valid_prefix {
        return Err(bad("Only PNG, JPEG, WebP, or GIF images can be attached."));
    }
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let name = body.name;
    let data_base64 = body.data_base64;
    let info = tauri::async_runtime::spawn_blocking(move || {
        runner::agent_save_attachment(Some(workspace), name, data_base64)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
    .map_err(bad)?;
    Ok(Json(json!(info)))
}

async fn git_context(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let git = crate::app_context::git_state(workspace.clone())
        .await
        .map_err(bad)?;
    let root = git.get("root").and_then(|v| v.as_str()).unwrap_or("");
    let current = git.get("current").and_then(|v| v.as_str()).unwrap_or("");
    let status = git.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if root.is_empty() && current.is_empty() && status.is_empty() {
        return Err(bad("No Git repository in this project."));
    }
    let branch = if current.is_empty() { "HEAD" } else { current };
    let diff = crate::app_context::git_file_diff(workspace, branch.to_string(), String::new())
        .await
        .ok()
        .and_then(|v| v.get("diff").and_then(|d| d.as_str()).map(str::to_owned))
        .unwrap_or_default();
    Ok(Json(json!({
        "root": root,
        "current": branch,
        "status": status,
        "diff": diff,
    })))
}

async fn diagnostics(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let report = tauri::async_runtime::spawn_blocking(move || {
        crate::app_context::diagnostics(&app, &workspace, Some(&id))
    })
    .await
    .map_err(|e| bad(e.to_string()))?;
    Ok(Json(report))
}

fn session_workspace(app: &tauri::AppHandle, id: &str) -> Result<String, ApiError> {
    app.state::<SessionLog>()
        .summaries()
        .into_iter()
        .find(|s| s.id == id)
        .map(|s| s.workspace)
        .ok_or(ApiError(
            StatusCode::NOT_FOUND,
            "This conversation is closed.".into(),
        ))
}
async fn bots_request(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(request): Json<crate::bots::Request>,
) -> ApiResult {
    authenticate(
        &state,
        &headers,
        !matches!(&request, crate::bots::Request::List {}),
    )?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let view = crate::bots::bots_request(app, request)
        .await
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    Ok(Json(json!(view)))
}
async fn bot_memory(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path((id, bot)): Path<(String, String)>,
    Json(request): Json<crate::memory::Request>,
) -> ApiResult {
    authenticate(
        &state,
        &headers,
        !matches!(&request, crate::memory::Request::List { .. }),
    )?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let view = crate::bots::bots_memory(app, bot, workspace, request)
        .await
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    Ok(Json(json!(view)))
}
async fn bot_chat(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path((id, bot)): Path<(String, String)>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let profile = app.state::<crate::bots::Store>().get(&bot).map_err(bad)?;
    if !profile.enabled {
        return Err(bad("This bot is disabled."));
    }
    let sessions = app.state::<SessionLog>().summaries();
    if let Some(existing) = sessions.iter().find(|s| {
        s.bot.as_ref().is_some_and(|b| b.id == bot)
            && s.workspace == workspace
            && !s.id.starts_with("bot-run-")
    }) {
        return Ok(Json(json!({"id":existing.id})));
    }
    if sessions.len() >= 32 {
        return Err(bad(
            "Close a desktop conversation before opening another bot.",
        ));
    }
    let tab = uuid::Uuid::new_v4().to_string();
    app.emit(
        "bot-chat-open",
        json!({"tab_id":tab,"bot":profile,"workspace":workspace}),
    )
    .map_err(|e| bad(e.to_string()))?;
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if let Some(session) = app
            .state::<SessionLog>()
            .summaries()
            .into_iter()
            .find(|s| s.id.starts_with(&format!("{tab}-agent-")))
        {
            return Ok(Json(json!({"id":session.id})));
        }
    }
    Err(bad("The desktop has not opened the bot conversation yet. Check Velum on your desktop before trying again."))
}
async fn automation_request(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(request): Json<crate::automation::Request>,
) -> ApiResult {
    authenticate(
        &state,
        &headers,
        !matches!(
            &request,
            crate::automation::Request::List {} | crate::automation::Request::Preview { .. }
        ),
    )?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let workspace_key = crate::automation::canonical(&workspace).map_err(bad)?;
    if let crate::automation::Request::Run { id }
    | crate::automation::Request::Pause { id, .. }
    | crate::automation::Request::SetAutomatic { id, .. }
    | crate::automation::Request::Stop { id } = &request
    {
        let view = app.state::<crate::automation::Store>().view();
        if !view
            .snapshot
            .jobs
            .iter()
            .any(|j| &j.id == id && j.workspace == workspace_key)
        {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "This job belongs to another workspace.".into(),
            ));
        }
    }
    let mut value = crate::automation::automation_request(app, request)
        .await
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    filter_automation_workspace(&mut value, &workspace_key);
    Ok(Json(value))
}
fn filter_automation_workspace(value: &mut Value, workspace: &str) {
    if let Some(jobs) = value.get_mut("jobs").and_then(|v| v.as_array_mut()) {
        jobs.retain(|j| j["workspace"].as_str() == Some(workspace));
        let ids = jobs
            .iter()
            .filter_map(|j| j["id"].as_str().map(str::to_owned))
            .collect::<Vec<_>>();
        if let Some(runs) = value.get_mut("runs").and_then(|v| v.as_array_mut()) {
            runs.retain(|r| {
                r["workspace"].as_str() == Some(workspace)
                    || r["workspace"].as_str().unwrap_or("").is_empty()
                        && r["job_id"]
                            .as_str()
                            .is_some_and(|id| ids.iter().any(|v| v == id))
            });
        }
    }
}
async fn kanban_request(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(request): Json<crate::kanban::Request>,
) -> ApiResult {
    authenticate(
        &state,
        &headers,
        !matches!(request, crate::kanban::Request::Load {}),
    )?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = app
        .state::<SessionLog>()
        .summaries()
        .into_iter()
        .find(|s| s.id == id)
        .ok_or(ApiError(
            StatusCode::NOT_FOUND,
            "This conversation is closed.".into(),
        ))?
        .workspace;
    let result = crate::kanban::kanban_request(app, workspace, request)
        .await
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    Ok(Json(json!(result)))
}

async fn memory_request(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(request): Json<crate::memory::Request>,
) -> ApiResult {
    let writing = !matches!(request, crate::memory::Request::List { .. });
    authenticate(&state, &headers, writing)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = app
        .state::<SessionLog>()
        .summaries()
        .into_iter()
        .find(|s| s.id == id)
        .ok_or(ApiError(
            StatusCode::NOT_FOUND,
            "This conversation is closed.".into(),
        ))?
        .workspace;
    let result = app
        .state::<crate::memory::Store>()
        .request(&workspace, request)
        .map_err(|e| ApiError(StatusCode::CONFLICT, e))?;
    if writing {
        crate::memory::changed(&app);
    }
    Ok(Json(json!(result)))
}

async fn stop(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    tauri::async_runtime::spawn_blocking(move || {
        runner::agent_stop(app.clone(), app.state::<runner::AgentState>(), id)
    })
    .await
    .map_err(|e| bad(e.to_string()))?
    .map_err(bad)?;
    Ok(Json(json!({"ok":true})))
}

async fn close_session(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let tab_id = id
        .split_once("-agent-")
        .map(|(tab, _)| tab)
        .unwrap_or(&id)
        .to_owned();
    app.emit("remote-chat-close", json!({"tab_id": tab_id}))
        .map_err(|e| bad(e.to_string()))?;
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_millis(80)).await;
        if !app
            .state::<SessionLog>()
            .summaries()
            .iter()
            .any(|s| s.id == id)
        {
            break;
        }
    }
    Ok(Json(json!({"ok": true})))
}

async fn providers_auth(State(state): State<WebState>, headers: HeaderMap) -> ApiResult {
    authenticate(&state, &headers, false)?;
    Ok(Json(crate::provider_auth::providers_auth_overview().await))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum ProviderAuthAction {
    ClaudeStart {
        id: String,
        #[serde(default)]
        mode: Option<String>,
    },
    ClaudeStatus {
        id: String,
    },
    ClaudeCancel {
        id: String,
    },
    ClaudeLogout {},
    AntigravityStart {
        id: String,
    },
    AntigravityStatus {
        id: String,
    },
    AntigravitySubmit {
        id: String,
        code: String,
    },
    AntigravityCancel {
        id: String,
    },
}

async fn providers_auth_action(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(action): Json<ProviderAuthAction>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    match action {
        ProviderAuthAction::ClaudeStart { id, mode } => {
            crate::provider_auth::claude_login_start(
                app.clone(),
                app.state::<crate::provider_auth::AuthState>(),
                id,
                mode,
            )
            .map_err(bad)?;
            Ok(Json(json!({"ok": true})))
        }
        ProviderAuthAction::ClaudeStatus { id } => {
            let snap = crate::provider_auth::claude_login_status(
                app.state::<crate::provider_auth::AuthState>(),
                id,
            )
            .map_err(bad)?;
            Ok(Json(json!(snap)))
        }
        ProviderAuthAction::ClaudeCancel { id } => {
            crate::provider_auth::claude_login_cancel(
                app.state::<crate::provider_auth::AuthState>(),
                id,
            );
            Ok(Json(json!({"ok": true})))
        }
        ProviderAuthAction::ClaudeLogout {} => {
            let status = crate::provider_auth::claude_auth_logout()
                .await
                .map_err(bad)?;
            Ok(Json(json!(status)))
        }
        ProviderAuthAction::AntigravityStart { id } => {
            crate::provider_auth::antigravity_login_start(
                app.clone(),
                app.state::<crate::provider_auth::AuthState>(),
                id,
            )
            .map_err(bad)?;
            Ok(Json(json!({"ok": true})))
        }
        ProviderAuthAction::AntigravityStatus { id } => {
            let snap = crate::provider_auth::antigravity_login_status(
                app.state::<crate::provider_auth::AuthState>(),
                id,
            )
            .map_err(bad)?;
            Ok(Json(json!(snap)))
        }
        ProviderAuthAction::AntigravitySubmit { id, code } => {
            crate::provider_auth::antigravity_login_submit(
                app.state::<crate::provider_auth::AuthState>(),
                id,
                code,
            )
            .map_err(bad)?;
            Ok(Json(json!({"ok": true})))
        }
        ProviderAuthAction::AntigravityCancel { id } => {
            crate::provider_auth::antigravity_login_cancel(
                app.state::<crate::provider_auth::AuthState>(),
                id,
            );
            Ok(Json(json!({"ok": true})))
        }
    }
}

async fn git_workstation_state(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let git = crate::app_context::git_state(workspace)
        .await
        .map_err(bad)?;
    Ok(Json(git))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitDiffQuery {
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    path: Option<String>,
}

async fn git_workstation_diff(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<GitDiffQuery>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let base = body.base.unwrap_or_default();
    let path = body.path.unwrap_or_default();
    let diff = crate::app_context::git_file_diff(workspace, base, path)
        .await
        .map_err(bad)?;
    Ok(Json(diff))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum GitWorkstationAction {
    Stage {
        path: Option<String>,
    },
    Unstage {
        path: Option<String>,
    },
    StageAll {},
    UnstageAll {},
    Discard {
        path: String,
    },
    Commit {
        message: String,
    },
    Checkout {
        branch: String,
        #[serde(default)]
        create: bool,
    },
    Pull {},
    Push {},
}

async fn git_workstation_action(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(action): Json<GitWorkstationAction>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let workspace = session_workspace(&app, &id)?;
    let ws_clone = workspace.clone();
    let output = tauri::async_runtime::spawn_blocking(move || {
        let root = std::path::Path::new(&ws_clone);
        match action {
            GitWorkstationAction::Stage { path } => {
                crate::workspace_tools::git_stage(root, path.as_deref())
            }
            GitWorkstationAction::Unstage { path } => {
                crate::workspace_tools::git_unstage(root, path.as_deref())
            }
            GitWorkstationAction::StageAll {} => crate::workspace_tools::git_stage(root, None),
            GitWorkstationAction::UnstageAll {} => crate::workspace_tools::git_unstage(root, None),
            GitWorkstationAction::Discard { path } => {
                crate::workspace_tools::git_discard(root, &path)
            }
            GitWorkstationAction::Commit { message } => {
                crate::workspace_tools::git_commit(root, &message)
            }
            GitWorkstationAction::Checkout { branch, create } => {
                crate::workspace_tools::git_checkout(root, &branch, create)
            }
            GitWorkstationAction::Pull {} => crate::workspace_tools::git_pull(root),
            GitWorkstationAction::Push {} => crate::workspace_tools::git_push(root),
        }
    })
    .await
    .map_err(|e| bad(e.to_string()))?
    .map_err(bad)?;
    let refreshed = crate::app_context::git_state(workspace)
        .await
        .map_err(bad)?;
    Ok(Json(
        json!({"ok": true, "output": output, "state": refreshed}),
    ))
}

#[derive(Default, Deserialize)]
struct TerminalPollQuery {
    #[serde(default)]
    after: u64,
}

async fn terminal_poll(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<TerminalPollQuery>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let snap = app
        .state::<crate::pty::PtyState>()
        .remote_snapshot(&id, query.after);
    Ok(Json(json!(snap)))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum TerminalAction {
    Open {
        #[serde(default)]
        mode: Option<String>,
        #[serde(default)]
        cols: Option<u16>,
        #[serde(default)]
        rows: Option<u16>,
    },
    Write {
        data: String,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Close {},
}

async fn terminal_action(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(action): Json<TerminalAction>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let pty = app.state::<crate::pty::PtyState>();
    match action {
        TerminalAction::Open { mode, cols, rows } => {
            let summary = app
                .state::<SessionLog>()
                .summaries()
                .into_iter()
                .find(|s| s.id == id)
                .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Conversation not found.".into()))?;
            let mode = mode.unwrap_or_else(|| "shell".into());
            let snap = pty
                .remote_open(
                    &id,
                    std::path::Path::new(&summary.workspace),
                    Some(summary.provider),
                    &mode,
                    cols.unwrap_or(92),
                    rows.unwrap_or(28),
                )
                .map_err(bad)?;
            Ok(Json(json!(snap)))
        }
        TerminalAction::Write { data } => {
            pty.remote_write(&id, &data).map_err(bad)?;
            Ok(Json(json!({"ok": true})))
        }
        TerminalAction::Resize { cols, rows } => {
            pty.remote_resize(&id, cols, rows).map_err(bad)?;
            Ok(Json(json!({"ok": true})))
        }
        TerminalAction::Close {} => {
            pty.remote_close(&id);
            Ok(Json(json!({"ok": true})))
        }
    }
}

async fn session_skills_get(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let installed = crate::skills::skills_list(app.state::<crate::skills::SkillState>());
    let selected = crate::runner::session_skill_ids(&app.state::<crate::runner::AgentState>(), &id);
    Ok(Json(json!({
        "installed": installed,
        "selected": selected,
    })))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum SessionSkillsAction {
    Select { skill_ids: Vec<String> },
    Enable { id: String, enabled: bool },
}

async fn session_skills_action(
    State(state): State<WebState>,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    Json(action): Json<SessionSkillsAction>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    match action {
        SessionSkillsAction::Select { skill_ids } => {
            let saved = crate::runner::agent_configure_skills(
                app.clone(),
                app.state::<crate::runner::AgentState>(),
                session_id,
                skill_ids,
            )
            .map_err(bad)?;
            Ok(Json(json!({"ok": true, "selected": saved})))
        }
        SessionSkillsAction::Enable { id, enabled } => {
            crate::skills::skills_enable(app.state::<crate::skills::SkillState>(), id, enabled)
                .map_err(bad)?;
            let installed = crate::skills::skills_list(app.state::<crate::skills::SkillState>());
            Ok(Json(json!({"ok": true, "installed": installed})))
        }
    }
}

async fn swarm_enable(State(state): State<WebState>, headers: HeaderMap) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let current = crate::tool_bridge::agent_tools_status(app.clone());
    let mut perms: crate::tool_bridge::Permissions =
        serde_json::from_value(current["permissions"].clone()).unwrap_or_default();
    if !perms.enabled || !perms.swarm {
        perms.enabled = true;
        perms.swarm = true;
        let updated = crate::tool_bridge::agent_tools_configure(app, perms).map_err(bad)?;
        return Ok(Json(updated));
    }
    Ok(Json(current))
}

async fn updates_get(State(state): State<WebState>, headers: HeaderMap) -> ApiResult {
    authenticate(&state, &headers, false)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    let status = crate::updates::updates_status(app.state::<crate::updates::UpdateState>());
    Ok(Json(json!(status)))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum UpdatesAction {
    Check {},
    Download {},
    Install {},
}

async fn updates_action(
    State(state): State<WebState>,
    headers: HeaderMap,
    Json(action): Json<UpdatesAction>,
) -> ApiResult {
    authenticate(&state, &headers, true)?;
    let app = state.app.ok_or_else(|| bad("Desktop unavailable."))?;
    match action {
        UpdatesAction::Check {} => {
            let status = crate::updates::updates_check(app).await.map_err(bad)?;
            Ok(Json(json!(status)))
        }
        UpdatesAction::Download {} => {
            let status = crate::updates::updates_download(app).await.map_err(bad)?;
            Ok(Json(json!(status)))
        }
        UpdatesAction::Install {} => {
            crate::updates::updates_install(app).await.map_err(bad)?;
            Ok(Json(json!({"ok": true, "restarting": true})))
        }
    }
}

async fn events(State(state): State<WebState>, headers: HeaderMap) -> Result<Response, ApiError> {
    authenticate(&state, &headers, false)?;
    let mut receiver = state.core.changes.subscribe();
    let stream = async_stream::stream! {
        yield Ok::<Event, Infallible>(Event::default().event("change").data("ready"));
        let mut check = tokio::time::interval(Duration::from_secs(2));
        loop {
            let changed = tokio::select! { result = receiver.changed() => { if result.is_err() { break; } true }, _ = check.tick() => false };
            if authenticate(&state, &headers, false).is_err() {
                yield Ok(Event::default().event("revoked").data("Pair again"));
                break;
            }
            if changed { yield Ok(Event::default().event("change").data("updated")); }
        }
    };
    Ok(Sse::new(stream)
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response())
}

async fn asset(State(state): State<WebState>, uri: axum::http::Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let name = if path.is_empty() { "remote.html" } else { path };
    let allowed = matches!(
        name,
        "remote.html"
            | "manifest.webmanifest"
            | "sw.js"
            | "velum-icon.png"
            | "velum-192.png"
            | "velum-512.png"
    ) || name.strip_prefix("assets/").is_some_and(|s| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    });
    if !allowed {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Some(app) = state.app else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(asset) = app.asset_resolver().get(name.into()) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut response = Response::new(Body::from(asset.bytes));
    if let Ok(mime) = HeaderValue::from_str(&asset.mime_type) {
        response.headers_mut().insert("content-type", mime);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::Request;
    use tower::ServiceExt;

    fn fixture(control: bool) -> (WebState, String) {
        let token = remote_auth::secret();
        let saved = Saved {
            enabled: true,
            lan_enabled: false,
            tunnel_enabled: false,
            devices: vec![Device {
                id: "phone".into(),
                name: "Test phone".into(),
                control,
                usb: false,
                lan: false,
                tunnel: false,
                credential_hash: remote_auth::hash(&token),
                created_at: remote_auth::now(),
                expires_at: remote_auth::now() + 60,
            }],
        };
        let (changes, _) = watch::channel(0);
        let core = Arc::new(Core {
            inner: Mutex::new(Inner {
                auth: Auth::new(saved),
                origin: Some("https://desktop.test.ts.net:8443".into()),
                server: None,
                serve: None,
                tailscale: tailscale::Status::default(),
                error: None,
                usb: None,
                usb_paused: false,
                lan: None,
                lan_status: lan::Status::default(),
                lan_error: None,
                tunnel: None,
                tunnel_status: tunnel::Status::default(),
                tunnel_error: None,
                pushed_tunnel: None,
            }),
            changes,
            operation: tokio::sync::Mutex::new(()),
            path: std::env::temp_dir()
                .join(format!("muse-remote-test-{}.json", uuid::Uuid::new_v4())),
        });
        (
            WebState {
                core,
                app: None,
                transport: Transport::Tailscale,
            },
            token,
        )
    }
    fn request(path: &str, token: Option<&str>, body: Option<Value>) -> Request<Body> {
        let mut request = Request::builder()
            .uri(path)
            .header("host", "desktop.test.ts.net:8443");
        if let Some(token) = token {
            request = request.header("cookie", format!("{COOKIE}={token}"));
        }
        if let Some(body) = body {
            request
                .method("POST")
                .header("origin", "https://desktop.test.ts.net:8443")
                .header("x-muse-request", "1")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        } else {
            request.body(Body::empty()).unwrap()
        }
    }
    async fn body(response: Response) -> Value {
        serde_json::from_slice(
            &axum::body::to_bytes(response.into_body(), 100_000)
                .await
                .unwrap(),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn private_data_requires_pairing_and_never_returns_credential_hash() {
        let (state, token) = fixture(true);
        for path in [
            "/api/me",
            "/api/sessions",
            "/api/sessions/one",
            "/api/sessions/one/diagnostics",
            "/api/events",
        ] {
            assert_eq!(
                router(state.clone())
                    .oneshot(request(path, None, None))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::UNAUTHORIZED
            );
        }
        let response = router(state)
            .oneshot(request("/api/me", Some(&token), None))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        let value = body(response).await;
        assert!(value["device"].get("credential_hash").is_none());
        assert_eq!(value["device"]["name"], "Test phone");
    }
    #[tokio::test]
    async fn host_origin_and_csrf_header_are_required() {
        let (state, token) = fixture(true);
        let mut evil = request("/api/me", Some(&token), None);
        evil.headers_mut()
            .insert("host", HeaderValue::from_static("attacker.example"));
        assert_eq!(
            router(state.clone()).oneshot(evil).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let mut evil = request("/api/logout", Some(&token), Some(json!({})));
        evil.headers_mut().insert(
            "origin",
            HeaderValue::from_static("https://attacker.example"),
        );
        assert_eq!(
            router(state.clone()).oneshot(evil).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
        let mut evil = request("/api/logout", Some(&token), Some(json!({})));
        evil.headers_mut().remove("x-muse-request");
        assert_eq!(
            router(state).oneshot(evil).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
    }
    #[tokio::test]
    async fn read_only_devices_cannot_send_or_stop_and_extra_controls_are_rejected() {
        let (state, token) = fixture(false);
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/options",
                    Some(&token),
                    Some(json!({"model":"test","reasoning":"high"}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request("/api/providers/codex/models", None, None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/options",
                    Some(&token),
                    Some(json!({"model":"test","reasoning":"high","yolo":true}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/send",
                    Some(&token),
                    Some(json!({"prompt":"hello"}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/stop",
                    Some(&token),
                    Some(json!({}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/send",
                    Some(&token),
                    Some(json!({"prompt":"hello","yolo":true}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/permissions",
                    Some(&token),
                    Some(json!({"yolo":true}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/permissions",
                    Some(&token),
                    Some(json!({"yolo":true,"extra":1}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/attach",
                    Some(&token),
                    Some(json!({"name":"pic.png","data_base64":"data:image/png;base64,AA=="}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request("/api/projects", None, None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/new",
                    Some(&token),
                    Some(json!({"workspace":"C:\\project","provider":"muse"}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/new",
                    Some(&token),
                    Some(json!({"workspace":"C:\\project","yolo":true}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request("/api/providers/auth", None, None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/providers/auth/action",
                    Some(&token),
                    Some(json!({"action":"claude_logout"}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/providers/auth/action",
                    Some(&token),
                    Some(json!({"action":"claude_logout","extra":1}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
        assert_eq!(
            router(state.clone())
                .oneshot(request(
                    "/api/sessions/one/close",
                    Some(&token),
                    Some(json!({}))
                ))
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        for (path, payload, expected) in [
            (
                "/api/sessions/one/git/action",
                json!({"action":"stage_all"}),
                StatusCode::FORBIDDEN,
            ),
            (
                "/api/sessions/one/git/action",
                json!({"action":"stage_all","extra":true}),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
            (
                "/api/sessions/one/terminal",
                json!({"action":"open"}),
                StatusCode::FORBIDDEN,
            ),
            (
                "/api/sessions/one/terminal",
                json!({"action":"write","data":"ls","extra":1}),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
            (
                "/api/sessions/one/skills",
                json!({"action":"select","skill_ids":[]}),
                StatusCode::FORBIDDEN,
            ),
            ("/api/swarm/enable", json!({}), StatusCode::FORBIDDEN),
            (
                "/api/updates",
                json!({"action":"check"}),
                StatusCode::FORBIDDEN,
            ),
            (
                "/api/updates",
                json!({"action":"check","extra":1}),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
        ] {
            assert_eq!(
                router(state.clone())
                    .oneshot(request(path, Some(&token), Some(payload)))
                    .await
                    .unwrap()
                    .status(),
                expected,
                "failed security check for {path}"
            );
        }
        assert_eq!(
            router(state)
                .oneshot(request("/api/updates", None, None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
    }
    #[tokio::test]
    async fn queue_api_requires_pairing_control_and_rejects_permission_overrides() {
        let (state, token) = fixture(false);
        for (payload, auth, expected) in [
            (json!({"action":"load"}), None, StatusCode::UNAUTHORIZED),
            (
                json!({"action":"resume"}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"pause"}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"clear"}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"remove","message_id":"one"}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"edit","message_id":"one","prompt":"Changed"}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"resume","yolo":true}),
                Some(token.as_str()),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
            (
                json!({"action":"load","workspace":"C:\\elsewhere"}),
                Some(token.as_str()),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
        ] {
            assert_eq!(
                router(state.clone())
                    .oneshot(request("/api/sessions/one/queue", auth, Some(payload)))
                    .await
                    .unwrap()
                    .status(),
                expected
            );
        }
    }
    #[tokio::test]
    async fn kanban_api_requires_pairing_control_and_fixed_workspace() {
        let (state, token) = fixture(false);
        for (body, auth, expected) in [
            (json!({"action":"load"}), None, StatusCode::UNAUTHORIZED),
            (
                json!({"action":"delete","id":"card","revision":0}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"restore","id":"card","revision":0}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"purge","id":"card","revision":0}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"move","id":"card","column":"done","before":null,"revision":0}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"load","workspace":"C:\\elsewhere"}),
                Some(token.as_str()),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
        ] {
            assert_eq!(
                router(state.clone())
                    .oneshot(request("/api/sessions/one/kanban", auth, Some(body)))
                    .await
                    .unwrap()
                    .status(),
                expected
            );
        }
    }
    #[tokio::test]
    async fn bot_and_schedule_controls_require_pairing_and_write_access() {
        let (state, token) = fixture(false);
        for (path, payload, auth, expected) in [
            (
                "/api/bots",
                json!({"action":"list"}),
                None,
                StatusCode::UNAUTHORIZED,
            ),
            (
                "/api/bots",
                json!({"action":"delete","id":"bot","revision":"r1"}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                "/api/sessions/one/bots/bot/chat",
                json!({}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                "/api/sessions/one/bots/bot/memory",
                json!({"action":"list","query":""}),
                None,
                StatusCode::UNAUTHORIZED,
            ),
            (
                "/api/sessions/one/bots/bot/memory",
                json!({"action":"configure","settings":{"enabled":false,"capture":"manual","budget_bytes":1000}}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                "/api/sessions/one/automation",
                json!({"action":"run","id":"job"}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                "/api/sessions/one/automation",
                json!({"action":"configure","enabled":true}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                "/api/sessions/one/automation",
                json!({"action":"list","workspace":"C:\\elsewhere"}),
                Some(token.as_str()),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
        ] {
            assert_eq!(
                router(state.clone())
                    .oneshot(request(path, auth, Some(payload)))
                    .await
                    .unwrap()
                    .status(),
                expected,
                "{path}"
            );
        }
    }
    #[test]
    fn run_history_keeps_its_workspace_after_a_task_is_unassigned() {
        let mut view = json!({"jobs":[{"id":"existing","workspace":"alpha"},{"id":"foreign","workspace":"beta"}],"runs":[{"id":"removed-task","job_id":"removed","workspace":"alpha"},{"id":"legacy","job_id":"existing"},{"id":"foreign","job_id":"foreign","workspace":"beta"},{"id":"unknown","job_id":"removed"}]});
        filter_automation_workspace(&mut view, "alpha");
        assert_eq!(view["jobs"].as_array().unwrap().len(), 1);
        assert_eq!(
            view["runs"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            vec!["removed-task", "legacy"]
        );
    }
    #[tokio::test]
    async fn memory_api_requires_pairing_control_and_fixed_workspace() {
        let (state, token) = fixture(false);
        for (body, auth, expected) in [
            (json!({"action":"list"}), None, StatusCode::UNAUTHORIZED),
            (
                json!({"action":"delete","id":"test","revision":"r1"}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"configure","settings":{"enabled":false,"capture":"manual","budget_bytes":1000}}),
                Some(token.as_str()),
                StatusCode::FORBIDDEN,
            ),
            (
                json!({"action":"list","workspace":"C:\\elsewhere"}),
                Some(token.as_str()),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
        ] {
            assert_eq!(
                router(state.clone())
                    .oneshot(request("/api/sessions/one/memory", auth, Some(body)))
                    .await
                    .unwrap()
                    .status(),
                expected
            );
        }
    }
    #[tokio::test]
    async fn pairing_cookie_needs_desktop_approval_and_revocation_is_immediate() {
        let (state, _) = fixture(true);
        let claim = remote_auth::secret();
        let (invitation, code) = state
            .core
            .inner
            .lock()
            .unwrap()
            .auth
            .invite(remote_auth::now());
        let response = router(state.clone())
            .oneshot(request(
                "/api/pair/claim",
                None,
                Some(json!({"invitation":invitation,"claim":claim,"name":"My phone"})),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let response = router(state.clone())
            .oneshot(request(
                "/api/pair/finish",
                None,
                Some(json!({"claim":claim})),
            ))
            .await
            .unwrap();
        assert!(response.headers().get("set-cookie").is_none());
        assert_eq!(body(response).await["pending"]["code"], code);
        state
            .core
            .inner
            .lock()
            .unwrap()
            .auth
            .approve(&code, true, remote_auth::now())
            .unwrap();
        let response = router(state.clone())
            .oneshot(request(
                "/api/pair/finish",
                None,
                Some(json!({"claim":claim})),
            ))
            .await
            .unwrap();
        let cookie = response.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .to_owned();
        assert!(cookie.contains("HttpOnly; Secure; SameSite=Strict"));
        let token = cookie.split(';').next().unwrap().split_once('=').unwrap().1;
        assert_eq!(
            router(state.clone())
                .oneshot(request("/api/me", Some(token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        state.core.inner.lock().unwrap().auth.saved.devices.clear();
        assert_eq!(
            router(state.clone())
                .oneshot(request("/api/me", Some(token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        let response = router(state)
            .oneshot(request(
                "/api/pair/finish",
                None,
                Some(json!({"claim":claim})),
            ))
            .await
            .unwrap();
        assert!(response.headers().get("set-cookie").is_none());
    }
    #[tokio::test]
    async fn disabling_remote_access_blocks_existing_cookies_and_path_traversal() {
        let (state, token) = fixture(true);
        for path in [
            "/index.html",
            "/assets/../../remote.json",
            "/api/agent_send",
            "/src/main.tsx",
        ] {
            assert_eq!(
                router(state.clone())
                    .oneshot(request(path, Some(&token), None))
                    .await
                    .unwrap()
                    .status(),
                StatusCode::NOT_FOUND
            );
        }
        state.core.inner.lock().unwrap().origin = None;
        assert_eq!(
            router(state)
                .oneshot(request("/api/me", Some(&token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    fn usb_request(path: &str, token: Option<&str>, body: Option<Value>) -> Request<Body> {
        let mut req = request(path, None, body);
        req.headers_mut()
            .insert("host", HeaderValue::from_static("127.0.0.1:43827"));
        if req.method() == Method::POST {
            req.headers_mut()
                .insert("origin", HeaderValue::from_static(usb::ORIGIN));
        }
        if let Some(token) = token {
            req.headers_mut().insert(
                "cookie",
                HeaderValue::from_str(&format!("{USB_COOKIE}={token}")).unwrap(),
            );
        }
        req
    }

    #[tokio::test]
    async fn usb_pairing_requires_approval_and_credentials_cannot_cross_transports() {
        let (tailnet, tail_token) = fixture(true);
        let mut cable = tailnet.clone();
        cable.transport = Transport::Usb;
        let (stop, _stopped) = oneshot::channel();
        let claim_token = remote_auth::secret();
        let (invitation, code) = {
            let mut inner = cable.core.inner.lock().unwrap();
            inner.usb = Some(UsbLink {
                device: usb::Device {
                    serial: "TEST".into(),
                    name: "Test USB phone".into(),
                    authorized: true,
                },
                _stop: stop,
            });
            let invitation = inner.auth.invite(remote_auth::now());
            inner.auth.pairing.as_mut().unwrap().usb = true;
            invitation
        };
        let claim_body =
            json!({"invitation": invitation, "claim": claim_token, "name": "USB phone"});
        assert_eq!(
            router(tailnet.clone())
                .oneshot(request("/api/pair/claim", None, Some(claim_body.clone())))
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            router(cable.clone())
                .oneshot(usb_request("/api/pair/claim", None, Some(claim_body)))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        let pending = router(cable.clone())
            .oneshot(usb_request(
                "/api/pair/finish",
                None,
                Some(json!({"claim": claim_token})),
            ))
            .await
            .unwrap();
        assert!(pending.headers().get("set-cookie").is_none());
        assert_eq!(body(pending).await["pending"]["code"], code);
        cable
            .core
            .inner
            .lock()
            .unwrap()
            .auth
            .approve(&code, true, remote_auth::now())
            .unwrap();
        let paired = router(cable.clone())
            .oneshot(usb_request(
                "/api/pair/finish",
                None,
                Some(json!({"claim": claim_token})),
            ))
            .await
            .unwrap();
        let cookie = paired.headers()["set-cookie"].to_str().unwrap();
        assert!(cookie.starts_with("muse-usb="));
        assert!(cookie.contains("HttpOnly; SameSite=Strict"));
        assert!(!cookie.contains("Secure")); // HTTP exists only inside authorized ADB forwarding.
        let usb_token = cookie.split(';').next().unwrap().split_once('=').unwrap().1;
        assert_eq!(
            router(cable.clone())
                .oneshot(usb_request("/api/me", Some(usb_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            router(tailnet.clone())
                .oneshot(request("/api/me", Some(usb_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            router(cable.clone())
                .oneshot(usb_request("/api/me", Some(&tail_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        let mut attack = usb_request("/api/logout", Some(usb_token), Some(json!({})));
        attack.headers_mut().insert(
            "origin",
            HeaderValue::from_static("http://attacker.example"),
        );
        assert_eq!(
            router(cable.clone())
                .oneshot(attack)
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        let mut attack = usb_request("/api/logout", Some(usb_token), Some(json!({})));
        attack.headers_mut().remove("x-muse-request");
        assert_eq!(
            router(cable.clone())
                .oneshot(attack)
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        cable.core.inner.lock().unwrap().origin = None;
        assert_eq!(
            router(cable.clone())
                .oneshot(usb_request("/api/me", Some(usb_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        take_usb(&cable.core);
        assert_eq!(
            router(cable)
                .oneshot(usb_request("/api/me", Some(usb_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    fn lan_request(path: &str, token: Option<&str>, body: Option<Value>) -> Request<Body> {
        let mut req = request(path, None, body);
        req.headers_mut()
            .insert("host", HeaderValue::from_static("10.0.0.160:43828"));
        if req.method() == Method::POST {
            req.headers_mut().insert(
                "origin",
                HeaderValue::from_static("http://10.0.0.160:43828"),
            );
        }
        if let Some(token) = token {
            req.headers_mut().insert(
                "cookie",
                HeaderValue::from_str(&format!("{LAN_COOKIE}={token}")).unwrap(),
            );
        }
        req
    }

    #[tokio::test]
    async fn lan_pairing_and_credentials_are_isolated_from_tailscale_and_usb() {
        let (tailnet, tail_token) = fixture(true);
        let mut lan_state = tailnet.clone();
        lan_state.transport = Transport::Lan;
        let (stop, _stopped) = oneshot::channel();
        let claim_token = remote_auth::secret();
        let (invitation, code) = {
            let mut inner = lan_state.core.inner.lock().unwrap();
            let ip = std::net::Ipv4Addr::new(10, 0, 0, 160);
            inner.lan = Some(LanLink {
                ip,
                origin: lan::origin(ip),
                _stop: stop,
            });
            let invitation = inner.auth.invite(remote_auth::now());
            inner.auth.pairing.as_mut().unwrap().lan = true;
            invitation
        };
        let claim_body =
            json!({"invitation": invitation, "claim": claim_token, "name": "Wi-Fi phone"});
        assert_eq!(
            router(tailnet.clone())
                .oneshot(request("/api/pair/claim", None, Some(claim_body.clone())))
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            router(lan_state.clone())
                .oneshot(lan_request("/api/pair/claim", None, Some(claim_body)))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        lan_state
            .core
            .inner
            .lock()
            .unwrap()
            .auth
            .approve(&code, true, remote_auth::now())
            .unwrap();
        let paired = router(lan_state.clone())
            .oneshot(lan_request(
                "/api/pair/finish",
                None,
                Some(json!({"claim": claim_token})),
            ))
            .await
            .unwrap();
        let cookie = paired.headers()["set-cookie"].to_str().unwrap();
        assert!(cookie.starts_with("muse-lan="));
        assert!(cookie.contains("HttpOnly; SameSite=Strict"));
        let lan_token = cookie.split(';').next().unwrap().split_once('=').unwrap().1;
        assert_eq!(
            router(lan_state.clone())
                .oneshot(lan_request("/api/me", Some(lan_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            router(tailnet)
                .oneshot(request("/api/me", Some(lan_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            router(lan_state.clone())
                .oneshot(lan_request("/api/me", Some(&tail_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        shutdown_lan(&lan_state.core);
        assert_eq!(
            router(lan_state)
                .oneshot(lan_request("/api/me", Some(lan_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    fn tunnel_request(
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> axum::http::Request<Body> {
        let mut req = if let Some(body) = body {
            axum::http::Request::builder()
                .method(Method::POST)
                .uri(path)
                .header("content-type", "application/json")
                .header("origin", "https://quiet-river.trycloudflare.com")
                .header("x-muse-request", "1")
                .body(Body::from(body.to_string()))
                .unwrap()
        } else {
            axum::http::Request::builder()
                .method(Method::GET)
                .uri(path)
                .body(Body::empty())
                .unwrap()
        };
        req.headers_mut().insert(
            "host",
            HeaderValue::from_static("quiet-river.trycloudflare.com"),
        );
        if let Some(token) = token {
            req.headers_mut().insert(
                "cookie",
                HeaderValue::from_str(&format!("{TUNNEL_COOKIE}={token}")).unwrap(),
            );
        }
        req
    }

    #[tokio::test]
    async fn tunnel_pairing_and_credentials_are_isolated_from_other_transports() {
        let (tailnet, tail_token) = fixture(true);
        let mut tunnel_state = tailnet.clone();
        tunnel_state.transport = Transport::Tunnel;
        let (stop, _stopped) = oneshot::channel();
        let claim_token = remote_auth::secret();
        let (invitation, code) = {
            let mut inner = tunnel_state.core.inner.lock().unwrap();
            inner.tunnel = Some(TunnelLink {
                origin: "https://quiet-river.trycloudflare.com".into(),
                _stop: stop,
                process: None,
            });
            let invitation = inner.auth.invite(remote_auth::now());
            inner.auth.pairing.as_mut().unwrap().tunnel = true;
            invitation
        };
        let claim_body =
            json!({"invitation": invitation, "claim": claim_token, "name": "Phone on 5G"});
        assert_eq!(
            router(tailnet.clone())
                .oneshot(request("/api/pair/claim", None, Some(claim_body.clone())))
                .await
                .unwrap()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            router(tunnel_state.clone())
                .oneshot(tunnel_request("/api/pair/claim", None, Some(claim_body)))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        tunnel_state
            .core
            .inner
            .lock()
            .unwrap()
            .auth
            .approve(&code, true, remote_auth::now())
            .unwrap();
        let paired = router(tunnel_state.clone())
            .oneshot(tunnel_request(
                "/api/pair/finish",
                None,
                Some(json!({"claim": claim_token})),
            ))
            .await
            .unwrap();
        let cookie = paired.headers()["set-cookie"].to_str().unwrap();
        assert!(cookie.starts_with("__Host-velum-tunnel="));
        assert!(cookie.contains("HttpOnly; Secure; SameSite=Strict"));
        let tunnel_token = cookie.split(';').next().unwrap().split_once('=').unwrap().1;
        assert_eq!(
            router(tunnel_state.clone())
                .oneshot(tunnel_request("/api/me", Some(tunnel_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            router(tailnet)
                .oneshot(request("/api/me", Some(tunnel_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            router(tunnel_state.clone())
                .oneshot(tunnel_request("/api/me", Some(&tail_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        shutdown_tunnel(&tunnel_state.core);
        assert_eq!(
            router(tunnel_state)
                .oneshot(tunnel_request("/api/me", Some(tunnel_token), None))
                .await
                .unwrap()
                .status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }
}
