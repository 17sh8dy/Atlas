//! Speech — Atlas saying things out loud, locally.
//!
//! ## Why a bundled engine rather than the OS voices
//!
//! Windows already has SAPI, and the WebView already has `speechSynthesis`.
//! Both were rejected: this machine ships only David, Mark and Zira, all
//! American, and a British voice needs a language pack the user has to install
//! by hand. An assistant that sounds right only after a system settings detour
//! is an assistant that sounds wrong.
//!
//! Piper synthesises on the CPU from a bundled neural model. No key, no
//! account, no network at speech time — the same standard every other
//! capability here is held to. Measured on this machine: a real-time factor of
//! about 0.055, so a sentence is ready in a fraction of the time it takes to
//! say it.
//!
//! ## This module synthesises. It does not play.
//!
//! It used to do both, via `PlaySoundW`. That was wrong twice over.
//!
//! It did not work: `PlaySoundW` was called from a `spawn_blocking` thread
//! that returned immediately afterwards, and asynchronous winmm playback does
//! not reliably outlive the thread that started it. The call returned `TRUE`
//! and the room stayed silent — the worst kind of failure, because it looks
//! like success from Rust.
//!
//! And it was the wrong seam: audio played by the OS is audio the WebView
//! cannot see. An audio-reactive visualiser needs an `AnalyserNode` over the
//! samples actually being heard, so the audio has to reach the page. Handing
//! back bytes gives the surface the analyser, real volume control, and a
//! genuine "finished" event — none of which `PlaySoundW` could offer.
//!
//! So: Rust owns synthesis, which is the part that needs the machine. The
//! renderer owns playback, which is the part that needs the speakers.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::Manager;

/// A selectable voice. Mirrors `SpeechVoice` in `@atlas/core`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpeechVoice {
    pub id: String,
    pub label: String,
    pub group: String,
    pub region: String,
}

/// The curated voices, and the only place a speaker number appears.
///
/// The model carries 109 speakers. Almost all of them are variations on a few
/// accents, and a picker listing all 109 would be a worse experience than one
/// listing eight that are audibly different from each other — which is why the
/// five male options here are five *regions*, not five shades of the same
/// received pronunciation.
///
/// The numbers are indices into the model's own speaker map, taken from
/// `en_GB-vctk-medium.onnx.json`. The `pNNN` in each comment is the VCTK
/// speaker id, kept so the metadata behind a label can be traced.
const VOICES: &[(&str, &str, &str, &str, i64)] = &[
    // id, label, group, region, speaker index
    ("male-surrey", "British male — Surrey", "male", "Surrey", 76), // p254
    ("male-london", "British male — London", "male", "London", 81), // p243
    ("male-birmingham", "British male — Birmingham", "male", "Birmingham", 104), // p256
    ("male-yorkshire", "British male — Yorkshire", "male", "Yorkshire", 12), // p270
    ("male-newcastle", "British male — Newcastle", "male", "Newcastle", 9), // p286
    ("female-southern", "British female — Southern England", "female", "Southern England", 107), // p225
    ("female-manchester", "British female — Manchester", "female", "Manchester", 1), // p236
    ("female-oxford", "British female — Oxford", "female", "Oxford", 11), // p276
];

const DEFAULT_VOICE: &str = "male-surrey";

fn speaker_for(voice_id: &str) -> i64 {
    VOICES
        .iter()
        .find(|(id, ..)| *id == voice_id)
        .or_else(|| VOICES.iter().find(|(id, ..)| *id == DEFAULT_VOICE))
        .map(|(.., speaker)| *speaker)
        .unwrap_or(0)
}

/// Where the engine and model live.
///
/// Bundled as Tauri resources in a shipped build, and read straight out of
/// `vendor/` during development so a rebuild is not needed to try a new voice.
/// Both are checked because both are real: the dev path does not exist on a
/// user's machine, and the resource path does not exist in a `cargo run`.
fn engine_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let bundled = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join("vendor").join("piper"));

    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("vendor")
        .join("piper");

    for candidate in [bundled, Some(dev)].into_iter().flatten() {
        if candidate.join("piper").join("piper.exe").exists() {
            return Some(candidate);
        }
    }
    None
}

/// The voice model, named once.
///
/// `engine_dir` finds the executable; this is the other half, and synthesis
/// needs both. Kept as a constant because `available` and `synthesize` have to
/// agree about it — a check for one file and a load of another is how a
/// capability comes to report true and then fail.
const MODEL: &str = "en_GB-vctk-medium.onnx";

/// True when this engine can actually speak.
///
/// Both pieces, not just the executable. `piper.exe` without its model is a
/// program that starts and then exits with "the voice model is missing", so
/// treating the exe alone as "installed" advertised a capability that could
/// only fail — and, through `speech_voices`, eight voices that could only
/// fail with it.
pub fn available(app: &tauri::AppHandle) -> bool {
    engine_dir(app).is_some_and(|dir| dir.join(MODEL).exists())
}

pub fn voices() -> Vec<SpeechVoice> {
    VOICES
        .iter()
        .map(|(id, label, group, region, _)| SpeechVoice {
            id: (*id).to_string(),
            label: (*label).to_string(),
            group: (*group).to_string(),
            region: (*region).to_string(),
        })
        .collect()
}

/// A scratch file that deletes itself.
///
/// ## Why this is not one fixed path
///
/// It used to be `%TEMP%\atlas-speech.wav` — one name, reused by every call.
/// Piper writes its output to a path rather than to stdout, so that name was
/// shared mutable state between concurrent synthesis runs, and nothing
/// serialised them: `synthesize_speech` hands each call to `spawn_blocking`,
/// and the renderer's `cancelled` flag is a JavaScript-side flag that does not
/// reach a process already running. Auditioning voices — clicking Preview
/// twice in quick succession, which the voice settings page is *designed* to
/// invite — put two `piper.exe` processes on one file, with two ways to lose:
///
/// - the second run's audio was read by the first, so Preview demonstrated the
///   wrong voice, which is the one thing that button must never do;
/// - the first run deleted the file the second was about to read, so a preview
///   that had actually synthesised correctly reported "produced nothing".
///
/// A unique name per call removes the sharing rather than guarding it. A lock
/// would also have worked and was rejected: it would make the second preview
/// wait for the first to finish speaking, when the point of clicking it is
/// that you have heard enough of the first.
///
/// ## Why a guard type rather than a delete at the end
///
/// The old code deleted the file after reading it, which is the one path that
/// leaks the least. Every early return — a spawn failure, a non-zero exit, a
/// read error — left the user's words in the temp directory. `Drop` runs on
/// all of those, so cleanup is no longer something a future edit can forget.
struct TempWav(PathBuf);

impl TempWav {
    /// A name no concurrent call can also pick.
    ///
    /// The process id separates two Atlas instances; the counter separates two
    /// calls within one. Both are needed: the counter alone repeats across a
    /// restart, and the pid alone repeats within a session.
    fn new() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let name = format!("atlas-speech-{}-{n}.wav", std::process::id());
        Self(std::env::temp_dir().join(name))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempWav {
    fn drop(&mut self) {
        // Best effort by design. A file that cannot be removed is not worth
        // failing a synthesis that already succeeded, and on Windows it means
        // something else has it open — which will not be true a moment later.
        let _ = fs::remove_file(&self.0);
    }
}

/// Synthesise `text` and return the WAV bytes.
///
/// Nothing is played here — see the note at the top of the file. The caller
/// gets audio it can analyse, scale and stop.
pub fn synthesize(
    app: &tauri::AppHandle,
    text: &str,
    voice_id: Option<String>,
    pace: Option<f32>,
) -> Result<Vec<u8>, String> {
    let spoken = text.trim();
    if spoken.is_empty() {
        return Ok(Vec::new());
    }
    // A cap, not a truncation of meaning: this reads out replies, and anything
    // past a few paragraphs is a wall of speech nobody wants to sit through.
    let spoken: String = spoken.chars().take(2000).collect();

    let dir = engine_dir(app).ok_or("The speech engine isn't installed.")?;
    let exe = dir.join("piper").join("piper.exe");
    let model = dir.join(MODEL);
    if !model.exists() {
        return Err("The voice model is missing.".into());
    }

    let speaker = speaker_for(voice_id.as_deref().unwrap_or(DEFAULT_VOICE));
    // Clamped rather than validated: an out-of-range pace should be brisk or
    // slow, never silence or a crash.
    let length_scale = pace.unwrap_or(1.06).clamp(0.6, 2.0);

    // Unique per call, and removed when this binding goes out of scope — on
    // the error paths below just as much as on the way out with audio.
    let out = TempWav::new();

    let mut command = Command::new(&exe);
    // Without this, every single utterance flashes a console window on screen.
    // Piper is a console program; nothing about it should be visible.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        // piper resolves espeak-ng-data relative to its own directory, so it
        // has to run from there or every synthesis fails on phonemisation.
        .current_dir(dir.join("piper"))
        .arg("--model")
        .arg(&model)
        .arg("--speaker")
        .arg(speaker.to_string())
        .arg("--length_scale")
        .arg(format!("{length_scale}"))
        .arg("--output_file")
        .arg(out.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        // Captured, not discarded. Piper reports a missing model, a bad
        // speaker index and a phonemisation failure here, and throwing that
        // away is what turns a fixable error into "it just doesn't work".
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Couldn't start the speech engine: {e}"))?;

    {
        // Taken, not borrowed, so it is *dropped* at the end of this block.
        // Piper reads its input to EOF; a stdin handle left open means it
        // waits forever for a line that is never coming.
        let mut stdin = child
            .stdin
            .take()
            .ok_or("Couldn't send text to the speech engine.")?;
        stdin
            .write_all(spoken.as_bytes())
            .map_err(|e| format!("Couldn't send text to the speech engine: {e}"))?;
        stdin
            .write_all(b"\n")
            .map_err(|e| format!("Couldn't send text to the speech engine: {e}"))?;
    }

    let finished = child
        .wait_with_output()
        .map_err(|e| format!("The speech engine didn't finish: {e}"))?;
    if !finished.status.success() || !out.path().exists() {
        let detail = String::from_utf8_lossy(&finished.stderr);
        // Piper logs progress to stderr even on success, so only the tail is
        // useful and only when something actually went wrong.
        let tail: String = detail.lines().rev().take(3).collect::<Vec<_>>().join(" | ");
        return Err(if tail.is_empty() {
            "The speech engine produced nothing.".to_string()
        } else {
            format!("The speech engine failed: {tail}")
        });
    }

    // The temp file has done its job the moment it is in memory. Piper writes
    // to a path rather than stdout, so the file is a step on the way, not
    // something to leave lying around with the user's words in it — `out`
    // removes it as it drops, whichever way this function returns.
    let bytes = fs::read(out.path()).map_err(|e| format!("Couldn't read the audio: {e}"))?;
    Ok(bytes)
}

// ---- commands ---------------------------------------------------------------
//
// Narrow and validated, like everything else the renderer can reach. Note what
// is *not* here: no path, no argument list, no engine selection. The renderer
// picks a voice by id from a fixed table and supplies text. It cannot point
// this at another executable, which is the same line `platform.rs` draws.

/// Every voice this build can actually produce.
///
/// The refined ones are appended only when their model is installed, which
/// keeps the picker honest: an option that cannot make a sound is worse than
/// no option at all, because the person choosing it has no way to tell a
/// missing model from a broken app.
///
/// They are listed first because when they are present they are the better
/// answer, and a picker's order is a recommendation whether or not it is meant
/// as one.
#[tauri::command]
pub fn speech_voices(app: tauri::AppHandle) -> Vec<SpeechVoice> {
    // `kokoro::voices` is empty when the refined engine is absent *and* when
    // only some of its voice files were fetched — it reports what can actually
    // be spoken, one voice at a time, so there is no separate gate here.
    //
    // Every engine is asked what it can speak right now, in picker order (the better answer first). Piper's own
    // adapter gates its fixed table of speakers on `available`, for the same reason it always was: either all eight
    // can be spoken or none can, and a build missing the engine must not offer eight voices that can only fail.
    let host = crate::speech_engine::Host { app: Some(&app) };
    crate::speech_engine::engines().iter().flat_map(|e| e.voices(&host)).collect()
}

/// Piper behind the shared engine interface. A wrapper only: its synthesis is `synthesize` above, unchanged.
pub struct PiperEngine;

impl crate::speech_engine::SpeechEngine for PiperEngine {
    fn id(&self) -> &'static str {
        "piper"
    }

    fn label(&self) -> &'static str {
        "Piper (fast, built in)"
    }

    fn voice_prefix(&self) -> Option<&'static str> {
        // The fallback: it owns every id that carries no other engine's prefix.
        None
    }

    fn capabilities(&self) -> crate::speech_engine::EngineCaps {
        crate::speech_engine::EngineCaps {
            // A child process per utterance, writing a file: the clip exists whole or not at all.
            streaming: false,
            cancellable: false,
            resident: false,
            voice_selection: true,
            pace_control: true,
        }
    }

    fn footprint(&self) -> crate::speech_engine::Footprint {
        // Bundled with the app; sizes not measured here, so not claimed.
        crate::speech_engine::Footprint { download_mb: None, disk_mb: None, ram_mb: None }
    }

    fn availability(&self, host: &crate::speech_engine::Host) -> crate::speech_engine::Availability {
        match host.app {
            Some(app) if available(app) => crate::speech_engine::Availability::ready(),
            _ => crate::speech_engine::Availability::missing("The built-in voice files are missing."),
        }
    }

    fn voices(&self, host: &crate::speech_engine::Host) -> Vec<SpeechVoice> {
        match host.app {
            Some(app) if available(app) => voices(),
            _ => Vec::new(),
        }
    }

    fn can_speak(&self, host: &crate::speech_engine::Host, _voice_id: Option<&str>) -> bool {
        // An unknown id becomes the default speaker, so any id is speakable while the engine is.
        host.app.is_some_and(available)
    }

    fn synthesize(&self, host: &crate::speech_engine::Host, req: &crate::speech_engine::SynthRequest) -> Result<Vec<u8>, String> {
        let app = host.app.ok_or("The speech engine isn't installed.")?;
        synthesize(app, req.text, req.voice_id.map(str::to_string), req.pace)
    }
}

/// Synthesise, and hand back the audio itself.
///
/// Returns a `Response`, which reaches JavaScript as an `ArrayBuffer` rather
/// than as JSON. A WAV serialised the ordinary way would become an array of a
/// hundred thousand numbers — megabytes of text to encode and parse for
/// something that is already bytes.
///
/// ## The voice id chooses the engine
///
/// There is no engine setting, and deliberately so. Two engines exposed as a
/// switch would mean a person has to understand what a "speech engine" is
/// before they can pick a voice, and then keep a voice choice and an engine
/// choice consistent by hand — with a broken pairing always reachable. A voice
/// belongs to exactly one engine, so the voice is the whole decision and the
/// wrong combination cannot be expressed.
///
/// A refined id with the model missing falls back to piper rather than
/// failing. That case is real: the preference is saved, and the model is a
/// separate download that can be absent on a fresh machine. Speaking in the
/// wrong voice is a far better answer than not speaking.
#[tauri::command]
pub async fn synthesize_speech(
    app: tauri::AppHandle,
    text: String,
    voice_id: Option<String>,
    pace: Option<f32>,
) -> Result<tauri::ipc::Response, String> {
    crate::stats::bump("voice.spoken", 1);
    // A halt silences Atlas. The renderer stops playback on its own (`voice
    // .stop`), but a synthesis requested in the moments before the stop
    // landed would otherwise come back afterwards and be spoken — Atlas
    // talking on about a task that was just emergency-stopped, which reads as
    // not having stopped at all.
    crate::halt::global().check()?;

    // Synthesis is CPU work measured in tenths of a second. Off the async
    // runtime's thread regardless, so a long reply can never stall the
    // window's event loop.
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        // The engine is chosen by the voice id, exactly as before (see `speech_engine::route`): `can_speak` rather
        // than `available`, so a refined id whose own voice file was never fetched takes the Piper fallback with the
        // id cleared instead of erroring.
        let cancel = crate::speech_engine::CancelToken::new();
        crate::speech_engine::synthesize_routed(&app, &text, voice_id, pace, &cancel)
    })
    .await
    .map_err(|e| format!("The speech task failed: {e}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// How a refined voice id is recognised. The one place the two engines' id
/// spaces meet, and the reason they can never collide.
pub const REFINED_PREFIX: &str = "kokoro-";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_voice_maps_to_a_speaker_and_the_default_is_one_of_them() {
        // The ids are the public contract: they are what settings hold on
        // disk, so a rename here silently retargets someone's saved voice.
        let ids: Vec<&str> = VOICES.iter().map(|(id, ..)| *id).collect();
        assert_eq!(
            ids,
            vec![
                "male-surrey",
                "male-london",
                "male-birmingham",
                "male-yorkshire",
                "male-newcastle",
                "female-southern",
                "female-manchester",
                "female-oxford",
            ]
        );
        assert!(VOICES.iter().any(|(id, ..)| *id == DEFAULT_VOICE));
        // An unknown id falls back to the default rather than to silence —
        // including a refined id, which reaches here only as `None` but must
        // not become speaker 0 if that ever changes.
        assert_eq!(speaker_for("no-such-voice"), speaker_for(DEFAULT_VOICE));
    }

    #[test]
    fn two_synthesis_runs_never_share_a_scratch_file() {
        // The race this fixes: one fixed name meant a second piper process
        // overwrote — or deleted — the audio the first was about to read.
        let a = TempWav::new();
        let b = TempWav::new();
        assert_ne!(a.path(), b.path(), "concurrent runs must not share a path");

        // Both live in the temp directory and are recognisably ours, so a
        // stray file can be traced back to Atlas.
        for wav in [&a, &b] {
            assert!(wav.path().starts_with(std::env::temp_dir()));
            let name = wav.path().file_name().unwrap().to_string_lossy().to_string();
            assert!(name.starts_with("atlas-speech-"), "unexpected name {name}");
            assert!(name.ends_with(".wav"), "unexpected name {name}");
        }
    }

    #[test]
    fn the_scratch_file_is_removed_even_when_synthesis_fails() {
        // Drop, not a delete at the end of the happy path: every early return
        // in `synthesize` used to leak the user's words into the temp
        // directory.
        let path = {
            let wav = TempWav::new();
            fs::write(wav.path(), b"RIFF").expect("write the scratch file");
            assert!(wav.path().exists());
            wav.path().to_path_buf()
        };
        assert!(!path.exists(), "the scratch file should be gone with the guard");
    }
}
