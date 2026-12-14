use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::{Arc, Mutex};
use tauri::State;

pub const DEFAULT_LOCAL_AI_PORTS: &[u16] = &[11434, 1234, 8080, 8000];
pub const MAX_HTTP_RESPONSE_BYTES: usize = 16 * 1024 * 1024; // 16 MiB

#[derive(Debug, Deserialize)]
pub struct NativeHttpRequest {
    pub url: String,
    pub method: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    /// Extra loopback ports beyond `DEFAULT_LOCAL_AI_PORTS`. Never read from IPC: a webview script
    /// could otherwise open any loopback port. Set only from Rust (tests).
    #[serde(skip)]
    pub allowed_local_ports: Option<Vec<u16>>,
    /// Provider whose keychain API key the proxy adds itself, so the key never enters the webview.
    #[serde(default, alias = "authProvider")]
    pub auth_provider: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct NativeHttpResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: HashMap<String, String>,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum NativeHttpStreamEvent {
    Meta {
        status: u16,
        status_text: String,
        headers: HashMap<String, String>,
    },
    Chunk {
        data: Vec<u8>,
    },
    Done,
    Error {
        message: String,
    },
}

#[derive(Default)]
struct ActiveHttpStreamsInner {
    next_seq: u64,
    tasks: HashMap<String, (u64, tauri::async_runtime::JoinHandle<()>)>,
}

#[derive(Clone, Default)]
pub struct ActiveHttpStreams {
    inner: Arc<Mutex<ActiveHttpStreamsInner>>,
}

impl ActiveHttpStreams {
    pub fn abort(&self, request_id: &str) -> Result<(), String> {
        let mut guard = self.inner.lock().map_err(|e| e.to_string())?;
        if let Some((_, handle)) = guard.tasks.remove(request_id) {
            handle.abort();
        }
        Ok(())
    }

    pub fn active_count(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .tasks
            .len()
    }
}

struct StreamCleanupGuard {
    streams: ActiveHttpStreams,
    request_id: String,
    seq: u64,
}

impl Drop for StreamCleanupGuard {
    fn drop(&mut self) {
        let mut guard = self.streams.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((entry_seq, _)) = guard.tasks.get(&self.request_id) {
            if *entry_seq == self.seq {
                guard.tasks.remove(&self.request_id);
            }
        }
    }
}

fn is_disallowed_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    ip.is_loopback()          // 127.0.0.0/8
        || ip.is_private()    // 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
        || ip.is_link_local() // 169.254.0.0/16 (cloud metadata & link-local)
        || ip.is_unspecified() // 0.0.0.0
        || ip.is_broadcast()  // 255.255.255.255
        || ip.is_multicast()  // 224.0.0.0/4
        || ip.is_documentation() // TEST-NETs
        || a == 0             // 0.0.0.0/8 "this network"
        || (a == 100 && (b & 0b1100_0000) == 64) // 100.64.0.0/10 CGNAT / Alibaba metadata
        || (a == 192 && b == 0 && ip.octets()[2] == 0) // 192.0.0.0/24 IETF protocol assignments
        || (a == 198 && (b == 18 || b == 19)) // 198.18.0.0/15 benchmarking
        || a >= 240           // 240.0.0.0/4 reserved
}

fn is_disallowed_ipv6(ip: Ipv6Addr) -> bool {
    let segs = ip.segments();
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_disallowed_ipv4(v4);
    }
    // IPv4-compatible IPv6 ::a.b.c.d (segments 0..6 all zero)
    if matches!(segs, [0, 0, 0, 0, 0, 0, _, _]) {
        if let Some(v4) = ip.to_ipv4() {
            return is_disallowed_ipv4(v4);
        }
    }
    let is_ula = (segs[0] & 0xfe00) == 0xfc00; // fc00::/7
    let is_link_local = (segs[0] & 0xffc0) == 0xfe80; // fe80::/10
    let is_site_local = (segs[0] & 0xffc0) == 0xfec0; // fec0::/10 deprecated site-local
    let is_doc = segs[0] == 0x2001 && segs[1] == 0x0db8; // 2001:db8::/32
    let is_nat64 = segs[0] == 0x0064 && segs[1] == 0xff9b; // 64:ff9b::/96 & 64:ff9b:1::/48
    let is_discard = segs[0] == 0x0100 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0; // 100::/64

    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || is_ula
        || is_link_local
        || is_site_local
        || is_doc
        || is_nat64
        || is_discard
}

/// DNS resolver for the AI proxy client that drops non-public addresses after lookup, so a public
/// hostname (e.g. `169.254.169.254.nip.io`) cannot point the proxy at loopback, private ranges or
/// cloud metadata. Only the literal name `localhost` may resolve to loopback (plain-HTTP local AI).
pub struct PublicOnlyResolver;

impl reqwest::dns::Resolve for PublicOnlyResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(resolve_public(name.as_str().to_string()))
    }
}

async fn resolve_public(
    host: String,
) -> Result<reqwest::dns::Addrs, Box<dyn std::error::Error + Send + Sync>> {
    let lookup = host.clone();
    let addrs: Vec<SocketAddr> =
        tauri::async_runtime::spawn_blocking(move || (lookup.as_str(), 0).to_socket_addrs())
            .await??
            .collect();
    let allowed = filter_resolved_addrs(&host, addrs);
    if allowed.is_empty() {
        return Err(format!("{} resolves only to non-public addresses", host).into());
    }
    Ok(Box::new(allowed.into_iter()))
}

fn filter_resolved_addrs(host: &str, addrs: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let is_localhost = host.trim_end_matches('.').eq_ignore_ascii_case("localhost");
    addrs
        .into_iter()
        .filter(|a| match a.ip() {
            IpAddr::V4(ip) => (is_localhost && ip.is_loopback()) || !is_disallowed_ipv4(ip),
            IpAddr::V6(ip) => (is_localhost && ip.is_loopback()) || !is_disallowed_ipv6(ip),
        })
        .collect()
}

fn is_disallowed_domain(domain: &str) -> bool {
    let d = domain.trim_end_matches('.').to_ascii_lowercase();
    d.is_empty()
        || d == "localhost"
        || d.ends_with(".localhost")
        || d.ends_with(".local")
        || d.ends_with(".internal")
        || d == "metadata"
}

fn is_allowed_local_port(port: u16, extra_ports: Option<&[u16]>) -> bool {
    if port == 0 {
        return false;
    }
    DEFAULT_LOCAL_AI_PORTS.contains(&port)
        || extra_ports.map_or(false, |ports| ports.contains(&port))
}

/// Validates AI proxy target URLs against SSRF:
/// - `https://` is permitted only to public, non-private, non-metadata, non-loopback hosts.
/// - `http://` is permitted ONLY on loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) and
///   only on allowlisted local AI ports (`11434, 1234, 8080, 8000` or `allowed_local_ports`).
pub fn validate_ai_url(
    raw_url: &str,
    allowed_local_ports: Option<&[u16]>,
) -> Result<reqwest::Url, String> {
    let trimmed = raw_url.trim();
    let raw_authority_has_at = trimmed
        .split_once("://")
        .and_then(|(_, rest)| rest.split(['/', '?', '#']).next())
        .map_or(false, |auth| auth.contains('@'));

    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("Invalid target URL: {}", e))?;

    if raw_authority_has_at
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.authority().contains('@')
    {
        return Err("URL userinfo (username/password) is not allowed".to_string());
    }

    let scheme = parsed.scheme();
    let host_str = parsed
        .host_str()
        .ok_or_else(|| "URL must contain a valid host".to_string())?;
    let parsed_ipv4 = host_str.parse::<Ipv4Addr>().ok();
    let parsed_ipv6 = host_str
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .and_then(|s| s.parse::<Ipv6Addr>().ok());

    if host_str.starts_with('[') && parsed_ipv6.is_none() {
        return Err(format!("Invalid IPv6 host: {}", host_str));
    }

    match scheme {
        "http" => {
            let is_exact_loopback = parsed_ipv4 == Some(Ipv4Addr::LOCALHOST)
                || parsed_ipv6 == Some(Ipv6Addr::LOCALHOST)
                || (parsed_ipv4.is_none()
                    && parsed_ipv6.is_none()
                    && host_str.eq_ignore_ascii_case("localhost"));
            if !is_exact_loopback {
                return Err(
                    "Plain HTTP is only allowed for loopback hosts (localhost, 127.0.0.1, [::1])"
                        .to_string(),
                );
            }
            let port = parsed
                .port_or_known_default()
                .ok_or_else(|| "URL must specify a valid port".to_string())?;
            if !is_allowed_local_port(port, allowed_local_ports) {
                return Err(format!(
                    "Local port {} is not in the allowlisted local AI ports",
                    port
                ));
            }
            Ok(parsed)
        }
        "https" => {
            if let Some(ip) = parsed_ipv4 {
                if is_disallowed_ipv4(ip) {
                    return Err(format!("Blocked non-public IPv4 address: {}", ip));
                }
            } else if let Some(ip) = parsed_ipv6 {
                if is_disallowed_ipv6(ip) {
                    return Err(format!("Blocked non-public IPv6 address: {}", ip));
                }
            } else if is_disallowed_domain(host_str) {
                return Err(format!("Blocked non-public HTTPS host: {}", host_str));
            }
            if parsed.port() == Some(0) {
                return Err("Port 0 is not allowed".to_string());
            }
            Ok(parsed)
        }
        other => Err(format!("Unsupported URL scheme: {}", other)),
    }
}

/// Header carrying `provider`'s key. First-party keys are pinned to their vendor's API host, so a
/// compromised webview cannot have the proxy send a stored key anywhere else. The custom key goes to
/// whatever (already SSRF-validated) endpoint the user configured.
pub fn provider_auth_header(
    provider: &str,
    url: &reqwest::Url,
    key: &str,
) -> Result<(&'static str, String), String> {
    let pinned_host = match provider {
        "gemini" => Some("generativelanguage.googleapis.com"),
        "anthropic" => Some("api.anthropic.com"),
        "openai" => Some("api.openai.com"),
        "custom" => None,
        _ => return Err(format!("Unsupported auth provider: {}", provider)),
    };
    if let Some(host) = pinned_host {
        if url.scheme() != "https" || url.host_str() != Some(host) {
            return Err(format!("The {} API key may only be sent to https://{}", provider, host));
        }
    }
    Ok(match provider {
        "gemini" => ("x-goog-api-key", key.to_string()),
        "anthropic" => ("x-api-key", key.to_string()),
        _ => ("authorization", format!("Bearer {}", key)),
    })
}

fn build_validated_request(
    client: &reqwest::Client,
    request: NativeHttpRequest,
) -> Result<reqwest::RequestBuilder, String> {
    let validated_url = validate_ai_url(&request.url, request.allowed_local_ports.as_deref())?;

    let method = match request.method.to_uppercase().as_str() {
        "POST" => reqwest::Method::POST,
        "GET" => reqwest::Method::GET,
        _ => return Err(format!("Unsupported HTTP method: {}", request.method)),
    };

    let auth = match request.auth_provider.as_deref() {
        Some(provider) => {
            let key = crate::commands::secrets::get_secret_with(
                &crate::commands::secrets::OsKeyringBackend,
                provider,
            )?
            .ok_or_else(|| format!("No {} API key is stored. Add it in AI Copilot Settings.", provider))?;
            Some(provider_auth_header(provider, &validated_url, &key)?)
        }
        None => None,
    };

    let mut req_builder = client.request(method, validated_url);

    if let Some(headers) = request.headers {
        for (key, value) in headers {
            // The proxy owns the auth header when it injects the key.
            if auth.as_ref().map_or(false, |(name, _)| key.eq_ignore_ascii_case(name)) {
                continue;
            }
            req_builder = req_builder.header(key, value);
        }
    }
    if let Some((name, value)) = auth {
        req_builder = req_builder.header(name, value);
    }

    if let Some(body) = request.body {
        req_builder = req_builder.body(body);
    }

    Ok(req_builder)
}

pub async fn execute_native_http(
    client: &reqwest::Client,
    request: NativeHttpRequest,
) -> Result<NativeHttpResponse, String> {
    let req_builder = build_validated_request(client, request)?;

    let mut response = req_builder
        .send()
        .await
        .map_err(|e| format!("Native request failed: {}", e))?;

    let status = response.status().as_u16();
    let status_text = response
        .status()
        .canonical_reason()
        .unwrap_or("")
        .to_string();

    let mut resp_headers = HashMap::new();
    for (key, value) in response.headers() {
        if let Ok(v) = value.to_str() {
            resp_headers.insert(key.to_string(), v.to_string());
        }
    }

    if let Some(content_len) = response.content_length() {
        if content_len > MAX_HTTP_RESPONSE_BYTES as u64 {
            return Err(format!(
                "Response body exceeds maximum allowed size of {} bytes",
                MAX_HTTP_RESPONSE_BYTES
            ));
        }
    }

    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Failed to read response body: {}", e))?
    {
        if buf.len().saturating_add(chunk.len()) > MAX_HTTP_RESPONSE_BYTES {
            return Err(format!(
                "Response body exceeds maximum allowed size of {} bytes",
                MAX_HTTP_RESPONSE_BYTES
            ));
        }
        buf.extend_from_slice(&chunk);
    }

    let body = String::from_utf8(buf)
        .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());

    Ok(NativeHttpResponse {
        status,
        status_text,
        headers: resp_headers,
        body,
    })
}

async fn run_stream_task(
    req_builder: reqwest::RequestBuilder,
    on_event: tauri::ipc::Channel<NativeHttpStreamEvent>,
) {
    let mut response = match req_builder.send().await {
        Ok(resp) => resp,
        Err(e) => {
            let _ = on_event.send(NativeHttpStreamEvent::Error {
                message: format!("Native stream request failed: {}", e),
            });
            return;
        }
    };

    let status = response.status().as_u16();
    let status_text = response
        .status()
        .canonical_reason()
        .unwrap_or("")
        .to_string();

    let mut resp_headers = HashMap::new();
    for (key, value) in response.headers() {
        if let Ok(v) = value.to_str() {
            resp_headers.insert(key.to_string(), v.to_string());
        }
    }

    if let Some(content_len) = response.content_length() {
        if content_len > MAX_HTTP_RESPONSE_BYTES as u64 {
            let _ = on_event.send(NativeHttpStreamEvent::Error {
                message: format!(
                    "Response body exceeds maximum allowed size of {} bytes",
                    MAX_HTTP_RESPONSE_BYTES
                ),
            });
            return;
        }
    }

    if on_event
        .send(NativeHttpStreamEvent::Meta {
            status,
            status_text,
            headers: resp_headers,
        })
        .is_err()
    {
        return;
    }

    let mut total_bytes: usize = 0;
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if total_bytes.saturating_add(chunk.len()) > MAX_HTTP_RESPONSE_BYTES {
                    let _ = on_event.send(NativeHttpStreamEvent::Error {
                        message: format!(
                            "Response body exceeds maximum allowed size of {} bytes",
                            MAX_HTTP_RESPONSE_BYTES
                        ),
                    });
                    return;
                }
                total_bytes += chunk.len();
                if on_event
                    .send(NativeHttpStreamEvent::Chunk {
                        data: chunk.to_vec(),
                    })
                    .is_err()
                {
                    return;
                }
            }
            Ok(None) => {
                let _ = on_event.send(NativeHttpStreamEvent::Done);
                return;
            }
            Err(e) => {
                let _ = on_event.send(NativeHttpStreamEvent::Error {
                    message: format!("Failed to read response stream: {}", e),
                });
                return;
            }
        }
    }
}

pub fn execute_native_http_stream(
    client: &reqwest::Client,
    streams: &ActiveHttpStreams,
    request_id: String,
    request: NativeHttpRequest,
    on_event: tauri::ipc::Channel<NativeHttpStreamEvent>,
) -> Result<(), String> {
    if request_id.trim().is_empty() {
        return Err("Stream request_id must not be empty".to_string());
    }
    let req_builder = build_validated_request(client, request)?;

    let mut guard = streams.inner.lock().map_err(|e| e.to_string())?;
    if let Some((_, existing)) = guard.tasks.remove(&request_id) {
        existing.abort();
    }
    guard.next_seq = guard.next_seq.wrapping_add(1);
    let seq = guard.next_seq;
    let streams_for_guard = streams.clone();
    let id_for_guard = request_id.clone();

    let handle = tauri::async_runtime::spawn(async move {
        let _cleanup = StreamCleanupGuard {
            streams: streams_for_guard,
            request_id: id_for_guard,
            seq,
        };
        run_stream_task(req_builder, on_event).await;
    });

    guard.tasks.insert(request_id, (seq, handle));
    Ok(())
}

#[tauri::command]
pub async fn http_fetch_native(
    client: State<'_, reqwest::Client>,
    request: NativeHttpRequest,
) -> Result<NativeHttpResponse, String> {
    execute_native_http(client.inner(), request).await
}

#[tauri::command]
pub async fn http_stream_native(
    request: NativeHttpRequest,
    request_id: String,
    on_event: tauri::ipc::Channel<NativeHttpStreamEvent>,
    client: State<'_, reqwest::Client>,
    streams: State<'_, ActiveHttpStreams>,
) -> Result<(), String> {
    execute_native_http_stream(client.inner(), streams.inner(), request_id, request, on_event)
}

#[tauri::command]
pub async fn http_abort_native(
    request_id: String,
    streams: State<'_, ActiveHttpStreams>,
) -> Result<(), String> {
    streams.abort(&request_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolver_drops_non_public_addresses_for_public_names() {
        let addrs: Vec<SocketAddr> = ["127.0.0.1:0", "169.254.169.254:0", "10.0.0.5:0", "[::1]:0", "93.184.216.34:0"]
            .iter()
            .map(|s| s.parse().unwrap())
            .collect();
        let kept = filter_resolved_addrs("169.254.169.254.nip.io", addrs.clone());
        assert_eq!(kept, vec!["93.184.216.34:0".parse::<SocketAddr>().unwrap()]);
        let local = filter_resolved_addrs("localhost", addrs);
        assert!(local.contains(&"127.0.0.1:0".parse().unwrap()));
        assert!(local.contains(&"[::1]:0".parse().unwrap()));
        assert!(!local.contains(&"10.0.0.5:0".parse().unwrap()));
    }

    #[test]
    fn provider_keys_are_pinned_to_their_vendor_host() {
        let u = |s: &str| reqwest::Url::parse(s).unwrap();
        assert_eq!(
            provider_auth_header("openai", &u("https://api.openai.com/v1/chat/completions"), "sk").unwrap(),
            ("authorization", "Bearer sk".to_string())
        );
        assert_eq!(
            provider_auth_header("gemini", &u("https://generativelanguage.googleapis.com/v1beta/x"), "k").unwrap().0,
            "x-goog-api-key"
        );
        assert_eq!(provider_auth_header("anthropic", &u("https://api.anthropic.com/v1/messages"), "k").unwrap().0, "x-api-key");
        for (p, url) in [
            ("openai", "https://evil.example.com/v1"),
            ("openai", "https://api.openai.com.evil.example.com/"),
            ("anthropic", "https://api.openai.com/v1"),
            ("gemini", "http://generativelanguage.googleapis.com/"),
        ] {
            assert!(provider_auth_header(p, &u(url), "k").is_err(), "{p} key must not go to {url}");
        }
        assert!(provider_auth_header("custom", &u("https://my-llm.example.com/v1"), "k").is_ok());
        assert!(provider_auth_header("ollama", &u("https://api.openai.com/"), "k").is_err());
    }

    #[test]
    fn ipc_cannot_set_extra_local_ports() {
        let req: NativeHttpRequest = serde_json::from_str(
            r#"{"url":"http://localhost:22/","method":"GET","allowedLocalPorts":[22],"allowed_local_ports":[22]}"#,
        )
        .unwrap();
        assert!(req.allowed_local_ports.is_none());
    }

    #[test]
    fn allows_public_https_ai_endpoints() {
        for url in [
            "https://api.openai.com/v1/chat/completions",
            "https://api.anthropic.com/v1/messages",
            "https://generativelanguage.googleapis.com/v1beta/models",
            "https://openrouter.ai/api/v1/chat/completions",
            "https://custom-llm.example.com:8443/v1/chat/completions",
        ] {
            assert!(validate_ai_url(url, None).is_ok(), "expected allowed: {url}");
        }
    }

    #[test]
    fn allows_loopback_http_only_on_allowlisted_ports() {
        for url in [
            "http://localhost:11434/api/chat",
            "http://127.0.0.1:1234/v1/chat/completions",
            "http://[::1]:8080/v1/chat/completions",
            "http://localhost:8000/v1/models",
        ] {
            assert!(validate_ai_url(url, None).is_ok(), "expected allowed: {url}");
        }

        // Custom port denied by default, allowed via allowed_local_ports
        assert!(validate_ai_url("http://localhost:9090/v1", None).is_err());
        assert!(validate_ai_url("http://localhost:9090/v1", Some(&[9090])).is_ok());
        assert!(validate_ai_url("http://127.0.0.1:9091/v1", Some(&[9090, 9091])).is_ok());
        // Port 0 is never allowed even if listed
        assert!(validate_ai_url("http://localhost:0/v1", Some(&[0])).is_err());
    }

    #[test]
    fn rejects_userinfo_in_urls() {
        for url in [
            "https://user:pass@api.openai.com/v1/models",
            "http://user:pass@localhost:11434/api/tags",
            "http://admin@127.0.0.1:11434/api/tags",
            "https://@api.openai.com/v1/models",
        ] {
            assert!(validate_ai_url(url, None).is_err(), "expected rejected: {url}");
        }
    }

    #[test]
    fn rejects_arbitrary_local_ports_and_non_loopback_http() {
        for url in [
            "http://localhost:80/admin",
            "http://localhost/admin",
            "http://localhost:6379/",
            "http://127.0.0.1:8642/api/status",
            "http://[::1]:9222/json",
            "http://127.0.0.2:11434/api/tags",
            "http://0.0.0.0:11434/api/tags",
            "http://api.openai.com/v1/chat/completions",
            "http://example.com:11434/v1",
        ] {
            assert!(validate_ai_url(url, None).is_err(), "expected rejected: {url}");
        }
    }

    #[test]
    fn rejects_private_metadata_loopback_and_bad_schemes() {
        for url in [
            "http://169.254.169.254/latest/meta-data/",
            "https://169.254.169.254/latest/meta-data/",
            "https://metadata.google.internal/computeMetadata/v1/",
            "https://internal.local/secret",
            "https://10.0.0.1/admin",
            "https://172.16.0.1/admin",
            "https://192.168.1.1/admin",
            "https://100.64.0.1/admin",
            "https://100.100.100.200/latest/meta-data",
            "https://0.0.0.0/admin",
            "https://localhost:11434/api/tags",
            "https://127.0.0.1:8443/secret",
            "https://[::1]:8443/secret",
            "https://[::ffff:127.0.0.1]/secret",
            "https://[::ffff:169.254.169.254]/latest/meta-data",
            "https://[fc00::1]/secret",
            "https://[fd12:3456:789a::1]/secret",
            "https://[fe80::1]/secret",
            "https://2130706433/secret",
            "file:///etc/passwd",
            "ftp://api.openai.com/file",
            "gopher://localhost:6379",
            "javascript:alert(1)",
            "",
        ] {
            assert!(validate_ai_url(url, None).is_err(), "expected rejected: {url}");
        }
    }

    fn spawn_single_response_server(response: Vec<u8>) -> u16 {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf);
                let _ = stream.write_all(&response);
                let _ = stream.flush();
            }
        });
        port
    }

    fn build_test_client() -> reqwest::Client {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(5))
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
    }

    #[tokio::test]
    async fn execute_native_http_does_not_follow_redirects() {
        let internal_port = spawn_single_response_server(
            b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nSECRET".to_vec(),
        );
        let redir_body = format!(
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{}/secret\r\nContent-Length: 0\r\n\r\n",
            internal_port
        );
        let redir_port = spawn_single_response_server(redir_body.into_bytes());

        let client = build_test_client();
        let res = execute_native_http(
            &client,
            NativeHttpRequest {
                url: format!("http://127.0.0.1:{}/", redir_port),
                method: "GET".to_string(),
                headers: None,
                body: None,
                allowed_local_ports: Some(vec![redir_port]),
                auth_provider: None,
            },
        )
        .await
        .unwrap();

        assert_eq!(res.status, 302);
        assert!(!res.body.contains("SECRET"));
    }

    #[tokio::test]
    async fn execute_native_http_caps_response_body_at_16_mib() {
        let oversized_len = MAX_HTTP_RESPONSE_BYTES + 1024;
        let mut raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n",
            oversized_len
        )
        .into_bytes();
        raw.resize(raw.len() + 4096, b'a');
        let port = spawn_single_response_server(raw);

        let client = build_test_client();
        let err = execute_native_http(
            &client,
            NativeHttpRequest {
                url: format!("http://127.0.0.1:{}/big", port),
                method: "GET".to_string(),
                headers: None,
                body: None,
                allowed_local_ports: Some(vec![port]),
                auth_provider: None,
            },
        )
        .await
        .unwrap_err();

        assert!(err.contains("exceeds maximum allowed size"), "got: {err}");
    }

    #[tokio::test]
    async fn execute_native_http_rejects_oversized_chunked_body_without_content_length() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\n\r\n",
                );
                let chunk = vec![b'x'; 1024 * 1024]; // 1 MiB chunk
                let header = format!("{:x}\r\n", chunk.len());
                for _ in 0..17 {
                    if stream.write_all(header.as_bytes()).is_err() {
                        break;
                    }
                    if stream.write_all(&chunk).is_err() {
                        break;
                    }
                    if stream.write_all(b"\r\n").is_err() {
                        break;
                    }
                }
                let _ = stream.write_all(b"0\r\n\r\n");
                let _ = stream.flush();
            }
        });

        let client = build_test_client();
        let err = execute_native_http(
            &client,
            NativeHttpRequest {
                url: format!("http://127.0.0.1:{}/chunked", port),
                method: "GET".to_string(),
                headers: None,
                body: None,
                allowed_local_ports: Some(vec![port]),
                auth_provider: None,
            },
        )
        .await
        .unwrap_err();

        assert!(err.contains("exceeds maximum allowed size"), "got: {err}");
    }

    fn make_recording_channel() -> (
        tauri::ipc::Channel<NativeHttpStreamEvent>,
        tokio::sync::mpsc::UnboundedReceiver<NativeHttpStreamEvent>,
    ) {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let channel = tauri::ipc::Channel::new(move |body| {
            let json = match body {
                tauri::ipc::InvokeResponseBody::Json(s) => s,
                tauri::ipc::InvokeResponseBody::Raw(bytes) => {
                    String::from_utf8(bytes).unwrap_or_default()
                }
            };
            let event: NativeHttpStreamEvent = serde_json::from_str(&json)
                .map_err(|e| tauri::Error::Io(std::io::Error::new(std::io::ErrorKind::InvalidData, e)))?;
            tx.send(event)
                .map_err(|_| tauri::Error::Io(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "closed")))
        });
        (channel, rx)
    }

    #[tokio::test]
    async fn execute_native_http_stream_enforces_ssrf_and_method_validation() {
        let client = build_test_client();
        let streams = ActiveHttpStreams::default();
        for bad_url in [
            "http://169.254.169.254/latest/meta-data/",
            "https://127.0.0.1:8443/v1/chat",
            "http://localhost:6379/",
            "https://user:pass@api.openai.com/v1/chat",
        ] {
            let (ch, _rx) = make_recording_channel();
            let res = execute_native_http_stream(
                &client,
                &streams,
                "req_bad".to_string(),
                NativeHttpRequest {
                    url: bad_url.to_string(),
                    method: "POST".to_string(),
                    headers: None,
                    body: None,
                    allowed_local_ports: None,
                    auth_provider: None,
                },
                ch,
            );
            assert!(res.is_err(), "expected SSRF rejection for {bad_url}");
        }
        assert_eq!(streams.active_count(), 0);
    }

    #[tokio::test]
    async fn execute_native_http_stream_emits_meta_incremental_chunks_and_done() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::mpsc as std_mpsc;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (allow_second_tx, allow_second_rx) = std_mpsc::channel::<()>();

        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n",
                );
                let c1 = b"data: {\"chunk\":1}\n\n";
                let _ = stream.write_all(format!("{:x}\r\n", c1.len()).as_bytes());
                let _ = stream.write_all(c1);
                let _ = stream.write_all(b"\r\n");
                let _ = stream.flush();

                // Block chunk 2 until the receiver proves chunk 1 arrived incrementally!
                let _ = allow_second_rx.recv_timeout(std::time::Duration::from_secs(3));
                let c2 = b"data: [DONE]\n\n";
                let _ = stream.write_all(format!("{:x}\r\n", c2.len()).as_bytes());
                let _ = stream.write_all(c2);
                let _ = stream.write_all(b"\r\n0\r\n\r\n");
                let _ = stream.flush();
            }
        });

        let client = build_test_client();
        let streams = ActiveHttpStreams::default();
        let (ch, mut rx) = make_recording_channel();

        execute_native_http_stream(
            &client,
            &streams,
            "req_stream_1".to_string(),
            NativeHttpRequest {
                url: format!("http://127.0.0.1:{}/sse", port),
                method: "POST".to_string(),
                headers: None,
                body: Some("{\"stream\":true}".to_string()),
                allowed_local_ports: Some(vec![port]),
                auth_provider: None,
            },
            ch,
        )
        .unwrap();

        let meta = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        match meta {
            NativeHttpStreamEvent::Meta { status, headers, .. } => {
                assert_eq!(status, 200);
                assert_eq!(
                    headers.get("content-type").map(String::as_str),
                    Some("text/event-stream")
                );
            }
            other => panic!("expected Meta, got {other:?}"),
        }

        let first_chunk = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        match first_chunk {
            NativeHttpStreamEvent::Chunk { data } => {
                assert_eq!(String::from_utf8_lossy(&data), "data: {\"chunk\":1}\n\n");
            }
            other => panic!("expected first Chunk before second was sent, got {other:?}"),
        }

        // Now allow the server to emit the second chunk and close
        allow_second_tx.send(()).unwrap();

        let second_chunk = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        match second_chunk {
            NativeHttpStreamEvent::Chunk { data } => {
                assert_eq!(String::from_utf8_lossy(&data), "data: [DONE]\n\n");
            }
            other => panic!("expected second Chunk, got {other:?}"),
        }

        let done = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(done, NativeHttpStreamEvent::Done), "expected Done, got {done:?}");

        // Wait briefly for cleanup guard to run
        for _ in 0..50 {
            if streams.active_count() == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert_eq!(streams.active_count(), 0);
    }

    #[tokio::test]
    async fn http_abort_native_cancels_inflight_stream_and_cleans_up() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();

        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n",
                );
                let _ = stream.flush();
                // Keep socket open until test completes
                let _ = done_rx.recv_timeout(std::time::Duration::from_secs(5));
            }
        });

        let client = build_test_client();
        let streams = ActiveHttpStreams::default();
        let (ch, mut rx) = make_recording_channel();

        execute_native_http_stream(
            &client,
            &streams,
            "req_abort_1".to_string(),
            NativeHttpRequest {
                url: format!("http://127.0.0.1:{}/hang", port),
                method: "GET".to_string(),
                headers: None,
                body: None,
                allowed_local_ports: Some(vec![port]),
                auth_provider: None,
            },
            ch,
        )
        .unwrap();

        let meta = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(meta, NativeHttpStreamEvent::Meta { status: 200, .. }));
        assert_eq!(streams.active_count(), 1);

        streams.abort("req_abort_1").unwrap();
        assert_eq!(streams.active_count(), 0);

        // Channel closes once aborted task drops `on_event`
        let next = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
            .await
            .unwrap();
        assert!(next.is_none(), "expected channel to drop cleanly after abort, got {next:?}");
        let _ = done_tx.send(());
    }

    #[tokio::test]
    async fn execute_native_http_stream_stops_when_channel_closes() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();

        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n",
                );
                let c1 = b"data: hi\n\n";
                let _ = stream.write_all(format!("{:x}\r\n", c1.len()).as_bytes());
                let _ = stream.write_all(c1);
                let _ = stream.write_all(b"\r\n");
                let _ = stream.flush();
                let _ = stop_rx.recv_timeout(std::time::Duration::from_secs(5));
            }
        });

        let client = build_test_client();
        let streams = ActiveHttpStreams::default();
        let (ch, rx) = make_recording_channel();
        // Drop receiver immediately so channel.send(...) returns BrokenPipe
        drop(rx);

        execute_native_http_stream(
            &client,
            &streams,
            "req_closed_channel".to_string(),
            NativeHttpRequest {
                url: format!("http://127.0.0.1:{}/sse", port),
                method: "GET".to_string(),
                headers: None,
                body: None,
                allowed_local_ports: Some(vec![port]),
                auth_provider: None,
            },
            ch,
        )
        .unwrap();

        for _ in 0..100 {
            if streams.active_count() == 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert_eq!(streams.active_count(), 0);
        let _ = stop_tx.send(());
    }

    #[tokio::test]
    async fn execute_native_http_stream_does_not_follow_redirects_and_enforces_size_cap() {
        // 1. Redirect check
        let internal_port = spawn_single_response_server(
            b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nSECRET".to_vec(),
        );
        let redir_body = format!(
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{}/secret\r\nContent-Length: 0\r\n\r\n",
            internal_port
        );
        let redir_port = spawn_single_response_server(redir_body.into_bytes());
        let client = build_test_client();
        let streams = ActiveHttpStreams::default();
        let (ch, mut rx) = make_recording_channel();

        execute_native_http_stream(
            &client,
            &streams,
            "req_redir".to_string(),
            NativeHttpRequest {
                url: format!("http://127.0.0.1:{}/", redir_port),
                method: "GET".to_string(),
                headers: None,
                body: None,
                allowed_local_ports: Some(vec![redir_port]),
                auth_provider: None,
            },
            ch,
        )
        .unwrap();

        let meta = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(meta, NativeHttpStreamEvent::Meta { status: 302, .. }));
        let done = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(matches!(done, NativeHttpStreamEvent::Done));

        // 2. Oversized Content-Length rejection check
        let oversized_len = MAX_HTTP_RESPONSE_BYTES + 1024;
        let mut raw = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\n\r\n",
            oversized_len
        )
        .into_bytes();
        raw.resize(raw.len() + 1024, b'a');
        let big_port = spawn_single_response_server(raw);
        let (ch2, mut rx2) = make_recording_channel();

        execute_native_http_stream(
            &client,
            &streams,
            "req_big".to_string(),
            NativeHttpRequest {
                url: format!("http://127.0.0.1:{}/big", big_port),
                method: "GET".to_string(),
                headers: None,
                body: None,
                allowed_local_ports: Some(vec![big_port]),
                auth_provider: None,
            },
            ch2,
        )
        .unwrap();

        let err_ev = tokio::time::timeout(std::time::Duration::from_secs(3), rx2.recv())
            .await
            .unwrap()
            .unwrap();
        match err_ev {
            NativeHttpStreamEvent::Error { message } => {
                assert!(message.contains("exceeds maximum allowed size"), "got: {message}");
            }
            other => panic!("expected Error event, got {other:?}"),
        }
    }
}
