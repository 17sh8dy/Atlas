//! Read-only questions about this PC and the network, from the tool-catalog pass:
//! DNS lookup, trace route, a running process's file, firmware (BIOS / board /
//! names) and whether the firewall and Defender are on.
//!
//! Nothing here changes anything. Host names are checked the way `ping.rs` checks
//! them; the one program that is run (`tracert.exe`) has fixed arguments and a host
//! that has passed that check; registry reads are of fixed keys and values.
//!
//! A process's command line is deliberately *not* offered: programs are often given
//! tokens and passwords that way, and Atlas does not read those out.

#![cfg(windows)]

use std::collections::BTreeSet;
use std::net::ToSocketAddrs;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;

use serde::Serialize;
use sysinfo::{Pid, ProcessesToUpdate, System};
use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
use winreg::RegKey;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

// ---- DNS lookup ----------------------------------------------------------------------

/// The addresses a name resolves to (IPv4 first).
#[tauri::command]
pub async fn dns_lookup(host: String) -> Result<Vec<String>, String> {
    crate::halt::global().check()?;
    if !crate::ping::is_plain_host(&host) {
        return Err("That doesn't look like a host name.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut v4 = BTreeSet::new();
        let mut v6 = BTreeSet::new();
        let found = (host.as_str(), 0u16).to_socket_addrs().map_err(|_| format!("I couldn't find “{host}” — is the name right?"))?;
        for a in found {
            if a.ip().is_ipv4() {
                v4.insert(a.ip().to_string());
            } else {
                v6.insert(a.ip().to_string());
            }
        }
        Ok(v4.into_iter().chain(v6).collect())
    })
    .await
    .map_err(|e| format!("The lookup failed: {e}"))?
}

// ---- trace route ---------------------------------------------------------------------

/// The hops to a host: `tracert -d` (no name lookups, so it is quick), at most 20 hops,
/// a second and a half each. Returns its output, one line per hop.
#[tauri::command]
pub async fn trace_route(host: String) -> Result<Vec<String>, String> {
    crate::halt::global().check()?;
    if !crate::ping::is_plain_host(&host) {
        return Err("That doesn't look like a host name or address.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("tracert.exe");
        cmd.args(["-d", "-h", "20", "-w", "1500"]).arg(&host).creation_flags(CREATE_NO_WINDOW);
        let out = crate::halt::global().run(cmd).map_err(|e| crate::halt::describe(&e, || format!("I couldn't run the trace: {e}")))?;
        let text = String::from_utf8_lossy(&out.stdout).into_owned();
        let lines: Vec<String> = text.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
        if lines.is_empty() {
            return Err("The trace gave nothing back.".into());
        }
        Ok(lines)
    })
    .await
    .map_err(|e| format!("The trace failed: {e}"))?
}

// ---- a process's file ------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessDetails {
    pub pid: u32,
    pub name: String,
    pub path: Option<String>,
    pub memory_bytes: u64,
    /// Seconds since it started.
    pub running_seconds: u64,
    pub parent_pid: Option<u32>,
}

/// Where a running process's program lives, how much memory it holds and how long it
/// has been up. Never its command line.
#[tauri::command]
pub async fn process_details(pid: u32) -> Result<ProcessDetails, String> {
    crate::halt::global().check()?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        let p = sys.process(Pid::from_u32(pid)).ok_or_else(|| "That process isn't running any more.".to_string())?;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        Ok(ProcessDetails {
            pid,
            name: p.name().to_string_lossy().into_owned(),
            path: p.exe().map(|e| crate::platform::plain_path(e)),
            memory_bytes: p.memory(),
            running_seconds: now.saturating_sub(p.start_time()),
            parent_pid: p.parent().map(|x| x.as_u32()),
        })
    })
    .await
    .map_err(|e| format!("Reading the process failed: {e}"))?
}

// ---- firmware ----------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FirmwareInfo {
    pub computer_name: String,
    pub user_name: String,
    pub bios_vendor: Option<String>,
    pub bios_version: Option<String>,
    pub bios_date: Option<String>,
    pub system_maker: Option<String>,
    pub system_model: Option<String>,
    pub board_maker: Option<String>,
    pub board_model: Option<String>,
}

fn reg_string(key: &RegKey, name: &str) -> Option<String> {
    key.get_value::<String, _>(name).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// BIOS, motherboard, computer name and the signed-in user's name.
#[tauri::command]
pub fn firmware_info() -> Result<FirmwareInfo, String> {
    crate::halt::global().check()?;
    let mut info = FirmwareInfo {
        computer_name: std::env::var("COMPUTERNAME").unwrap_or_default(),
        user_name: std::env::var("USERNAME").unwrap_or_default(),
        ..Default::default()
    };
    if let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(r"HARDWARE\DESCRIPTION\System\BIOS", KEY_READ) {
        info.bios_vendor = reg_string(&k, "BIOSVendor");
        info.bios_version = reg_string(&k, "BIOSVersion");
        info.bios_date = reg_string(&k, "BIOSReleaseDate");
        info.system_maker = reg_string(&k, "SystemManufacturer");
        info.system_model = reg_string(&k, "SystemProductName");
        info.board_maker = reg_string(&k, "BaseBoardManufacturer");
        info.board_model = reg_string(&k, "BaseBoardProduct");
    }
    Ok(info)
}

// ---- security status ----------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SecurityStatus {
    /// Per profile (domain, private, public); None when Windows does not say.
    pub firewall_domain: Option<bool>,
    pub firewall_private: Option<bool>,
    pub firewall_public: Option<bool>,
    /// Defender's real-time protection; None when it can't be read (another antivirus may be in charge).
    pub defender_realtime: Option<bool>,
    /// Whether Atlas itself is running with administrator rights.
    pub atlas_elevated: bool,
}

fn firewall_on(profile: &str) -> Option<bool> {
    let path = format!(r"SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\{profile}");
    let k = RegKey::predef(HKEY_LOCAL_MACHINE).open_subkey_with_flags(path, KEY_READ).ok()?;
    k.get_value::<u32, _>("EnableFirewall").ok().map(|v| v != 0)
}

fn current_process_elevated() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut info = TOKEN_ELEVATION::default();
        let mut returned = 0u32;
        let ok = GetTokenInformation(token, TokenElevation, Some(&mut info as *mut _ as *mut _), std::mem::size_of::<TOKEN_ELEVATION>() as u32, &mut returned).is_ok();
        let _ = CloseHandle(token);
        ok && info.TokenIsElevated != 0
    }
}

/// Is the firewall on, is Defender watching, is Atlas running as administrator. Reads only.
#[tauri::command]
pub fn security_status() -> Result<SecurityStatus, String> {
    crate::halt::global().check()?;
    let defender = RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey_with_flags(r"SOFTWARE\Microsoft\Windows Defender\Real-Time Protection", KEY_READ)
        .ok()
        // The value says "disabled"; absent means it is on.
        .map(|k| k.get_value::<u32, _>("DisableRealtimeMonitoring").map(|v| v == 0).unwrap_or(true));
    Ok(SecurityStatus {
        firewall_domain: firewall_on("DomainProfile"),
        firewall_private: firewall_on("StandardProfile"),
        firewall_public: firewall_on("PublicProfile"),
        defender_realtime: defender,
        atlas_elevated: current_process_elevated(),
    })
}

// ---- which helper programs are installed ---------------------------------------------------

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolVersions {
    pub git: Option<String>,
    pub ffmpeg: Option<String>,
}

fn first_line(cmd: &mut Command) -> Option<String> {
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = crate::halt::global().run(std::mem::replace(cmd, Command::new("cmd"))).ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout).lines().next().map(|l| l.trim().to_string()).filter(|l| !l.is_empty())
}

/// Whether git and ffmpeg are installed, and their versions. Fixed programs, fixed arguments.
#[tauri::command]
pub async fn tool_versions() -> Result<ToolVersions, String> {
    crate::halt::global().check()?;
    tauri::async_runtime::spawn_blocking(|| {
        let git = first_line(Command::new("git").arg("--version"));
        let ffmpeg = crate::media_tools::find_ffmpeg().and_then(|p| first_line(Command::new(p).arg("-version")));
        Ok(ToolVersions { git, ffmpeg })
    })
    .await
    .map_err(|e| format!("The check failed: {e}"))?
}

// ---- a Microsoft Defender scan ---------------------------------------------------------------

/// One thing Defender reported, and the files it named for it.
#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DefenderThreat {
    pub name: String,
    pub files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DefenderScan {
    /// "quick", or the file or folder that was scanned.
    pub scope: String,
    /// A file or folder scan is report-only (`-DisableRemediation`): Defender changes nothing.
    /// A quick scan leaves anything found to Defender's own settings, as any Defender scan does.
    pub report_only: bool,
    /// It ran past the time limit and was stopped; `threats` is then whatever it said so far.
    pub timed_out: bool,
    pub threats: Vec<DefenderThreat>,
    /// Defender's own "Scanning … found …" line, when it printed one.
    pub summary: Option<String>,
}

/// The Defender command-line scanner: the platform's `CurrentVersion` (a junction Defender keeps
/// pointing at the copy in use), else the newest versioned platform copy, else Program Files.
fn find_mpcmdrun() -> Option<PathBuf> {
    let parse = |name: &str| -> Vec<u64> {
        name.split(|c: char| c == '.' || c == '-').map(|p| p.parse::<u64>().unwrap_or(0)).collect()
    };
    let root = std::env::var_os("ProgramData").map(|d| PathBuf::from(d).join(r"Microsoft\Windows Defender\Platform"));
    if let Some(current) = root.as_ref().map(|r| r.join(r"CurrentVersion\MpCmdRun.exe")).filter(|p| p.is_file()) {
        return Some(current);
    }
    let platform = root
        .and_then(|d| std::fs::read_dir(d).ok())
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.join("MpCmdRun.exe").is_file())
        .max_by_key(|p| parse(&p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()))
        .map(|p| p.join("MpCmdRun.exe"));
    platform.or_else(|| {
        let p = PathBuf::from(std::env::var_os("ProgramFiles").unwrap_or_else(|| r"C:\Program Files".into()))
            .join(r"Windows Defender\MpCmdRun.exe");
        p.is_file().then_some(p)
    })
}

/// Read MpCmdRun's text. Pure, so the format is tested without running a scan.
fn parse_defender_output(text: &str) -> (Vec<DefenderThreat>, Option<String>) {
    let mut threats: Vec<DefenderThreat> = Vec::new();
    let mut summary = None;
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with("Scanning ") && (t.contains(" found ") || t.ends_with("no threats.")) {
            summary = Some(t.to_string());
            continue;
        }
        let Some((key, value)) = t.split_once(':') else { continue };
        let (key, value) = (key.trim().to_ascii_lowercase(), value.trim());
        if key == "threat" && !value.is_empty() {
            threats.push(DefenderThreat { name: value.to_string(), files: Vec::new() });
        } else if key == "file" && !value.is_empty() {
            if let Some(last) = threats.last_mut() {
                last.files.push(value.to_string());
            }
        }
    }
    (threats, summary)
}

/// Run a Microsoft Defender scan with Windows' own scanner and report what it found.
///
/// `path` empty → a quick scan (Defender handles anything it finds by its own settings, as every
/// Defender scan does). `path` given → a scan of that file or folder, which must be inside the
/// Allowed Folders, run report-only (`-DisableRemediation`), so nothing is moved or removed.
/// Atlas itself never deletes or quarantines anything. Fixed program, fixed arguments.
#[tauri::command]
pub async fn defender_scan(path: Option<String>) -> Result<DefenderScan, String> {
    crate::halt::global().check()?;
    let target = path.map(|p| p.trim().trim_matches('"').to_string()).filter(|p| !p.is_empty());
    if let Some(t) = &target {
        let p = PathBuf::from(t);
        if !p.is_absolute() || !crate::platform::is_permitted(&p) || !p.exists() {
            return Err("I can only scan a file or folder inside the folders Atlas can touch. For the whole PC, ask for a quick scan.".into());
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let exe = find_mpcmdrun().ok_or(
            "Microsoft Defender's scanner isn't on this PC (another antivirus may be in charge). Open its own app to scan.",
        )?;
        let mut cmd = Command::new(&exe);
        match &target {
            None => {
                cmd.args(["-Scan", "-ScanType", "1"]);
            }
            Some(t) => {
                cmd.args(["-Scan", "-ScanType", "3", "-File"]).arg(t).arg("-DisableRemediation");
            }
        }
        cmd.creation_flags(CREATE_NO_WINDOW);
        let limit = std::time::Duration::from_secs(if target.is_some() { 60 * 60 } else { 45 * 60 });
        let (out, timed_out) = crate::halt::global()
            .run_for(cmd, limit)
            .map_err(|e| crate::halt::describe(&e, || format!("I couldn't start the Defender scan: {e}")))?;
        if timed_out {
            // Stopping the program does not always stop the scan inside Defender's service.
            let mut cancel = Command::new(&exe);
            cancel.args(["-Scan", "-Cancel"]).creation_flags(CREATE_NO_WINDOW);
            let _ = crate::halt::global().run_for(cancel, std::time::Duration::from_secs(30));
        }
        let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        let (threats, summary) = parse_defender_output(&text);
        if !timed_out && threats.is_empty() && summary.is_none() {
            if let Some(hr) = text.lines().find(|l| l.contains("hr = 0x")) {
                return Err(format!(
                    "Defender couldn't run the scan ({}). It may be turned off, or another antivirus may be in charge.",
                    hr.trim()
                ));
            }
            if !out.status.success() {
                return Err("Defender's scan ended without a result. Open Windows Security to scan from there.".into());
            }
        }
        Ok(DefenderScan {
            scope: target.clone().unwrap_or_else(|| "quick".into()),
            report_only: target.is_some(),
            timed_out,
            threats,
            summary,
        })
    })
    .await
    .map_err(|e| format!("The scan failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defender_output_with_a_threat_is_read() {
        let text = "Scan starting...\r\nScan finished.\r\nScanning D:\\x found 1 threats.\r\n\r\n<===========================LIST OF DETECTED THREATS==========================>\r\n----------------------------- Threat information ------------------------------\r\nThreat                  : Virus:DOS/EICAR_Test_File\r\nResources               : 1 total\r\n    file                : D:\\x\\eicar.com\r\n-------------------------------------------------------------------------------\r\n";
        let (threats, summary) = parse_defender_output(text);
        assert_eq!(summary.as_deref(), Some("Scanning D:\\x found 1 threats."));
        assert_eq!(
            threats,
            vec![DefenderThreat { name: "Virus:DOS/EICAR_Test_File".into(), files: vec!["D:\\x\\eicar.com".into()] }]
        );
    }

    #[test]
    fn defender_output_with_nothing_found_is_read() {
        let (threats, summary) = parse_defender_output("Scan starting...\nScan finished.\nScanning found no threats.\n");
        assert!(threats.is_empty());
        assert_eq!(summary.as_deref(), Some("Scanning found no threats."));
        let (none, no_summary) = parse_defender_output("CmdTool: Failed with hr = 0x800106BA. Check C:\\...\\MpCmdRun.log");
        assert!(none.is_empty() && no_summary.is_none());
    }

    #[test]
    fn a_scan_outside_the_allowed_folders_is_refused_before_anything_runs() {
        let r = tauri::async_runtime::block_on(defender_scan(Some(r"C:\Windows\System32".into())));
        assert!(r.unwrap_err().contains("inside the folders Atlas can touch"));
        let r = tauri::async_runtime::block_on(defender_scan(Some("relative\\path".into())));
        assert!(r.is_err());
    }

    #[test]
    fn firmware_names_this_pc() {
        let f = firmware_info().unwrap();
        assert!(!f.computer_name.is_empty());
    }

    #[test]
    fn a_running_process_has_a_path_and_no_command_line() {
        let pid = std::process::id();
        let mut sys = System::new();
        sys.refresh_processes(ProcessesToUpdate::All, true);
        let p = sys.process(Pid::from_u32(pid)).expect("this process");
        assert!(p.exe().is_some());
    }

    #[test]
    fn the_security_status_reads_without_failing() {
        let _ = security_status().unwrap();
    }
}
