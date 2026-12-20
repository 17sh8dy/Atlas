//! The speech engine seam: one interface behind which Piper, Kokoro and any engine added later sit.
//!
//! ## Why this exists
//!
//! `speech.rs` grew two engines by branching: `if refined && kokoro::can_speak(..) { kokoro } else { piper }`. That is
//! fine for two and wrong for three, because every new engine would mean editing the dispatcher, the voice list and the
//! fallback rules in three places, and each edit is a chance to change what the others do. This module names the
//! questions the code was already asking of an engine, so a new one answers them instead of adding a branch.
//!
//! ## What did NOT change
//!
//! Piper and Kokoro keep their own synthesis code, byte for byte. They are wrapped, not rewritten, and `route` reproduces
//! the old dispatch exactly: a voice id that carries an engine's prefix goes to that engine if it can speak it; any id it
//! cannot speak falls back to the default engine (Piper) with the id cleared, because Piper would silently map a foreign
//! id to its own speaker. The voice id still chooses the engine; there is still no engine setting and no way for the
//! renderer to name a path or a program. (See the note on `synthesize_speech`.)
//!
//! ## What an engine states about itself
//!
//! * `capabilities` — whether it can stream audio, be cancelled part-way, stays resident in memory, takes a voice and a
//!   pace. Today neither shipped engine streams or cancels mid-sentence (Piper is a child process per utterance, Kokoro is
//!   one blocking inference), and they say so; the renderer already pipelines a reply sentence by sentence, which is
//!   where their latency is hidden. An engine whose model streams tokens says `streaming: true` and overrides
//!   [`SpeechEngine::synthesize_stream`]; the default implementation delivers the whole clip as one chunk, so a caller
//!   written for streaming works with every engine.
//! * `footprint` — download, disk and memory, so Settings can show real numbers before anything is fetched.
//! * `availability` — ready, or the reason it is not ("needs a download", "needs a GPU"), so the picker never offers a
//!   voice that can only fail.
//!
//! ## Cancellation
//!
//! [`CancelToken`] is "stop speaking this" plus the global emergency stop. An engine that can interrupt itself polls it
//! between units of work; one that cannot is still never *started* after a cancel (the dispatcher checks first).
//!
//! ## No new door
//! `speech_engines` below is read-only (it reports state) and is in the authorization inventory. No command here runs a
//! program or takes a path.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::Serialize;

use crate::speech::SpeechVoice;

/// What an engine needs from the app to look at its files. `None` in tests, where fake engines never touch it.
pub struct Host<'a> {
    pub app: Option<&'a tauri::AppHandle>,
}

/// "Stop this utterance." Cloneable so the caller keeps a handle while the engine holds another.
#[derive(Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    /// True after `cancel`, or while the global emergency stop is in effect.
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst) || crate::halt::global().check().is_err()
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineCaps {
    /// Can deliver audio before the whole clip is finished.
    pub streaming: bool,
    /// Can stop part-way through one clip (otherwise it only stops between clips).
    pub cancellable: bool,
    /// Keeps its model in memory between utterances.
    pub resident: bool,
    /// Offers more than one voice.
    pub voice_selection: bool,
    /// Honours the pace setting.
    pub pace_control: bool,
}

/// Approximate sizes in megabytes; `None` where not known yet. Never a promise.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Footprint {
    pub download_mb: Option<u32>,
    pub disk_mb: Option<u32>,
    pub ram_mb: Option<u32>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Availability {
    pub ready: bool,
    /// Why not, in words a person can act on. Empty when ready.
    pub reason: String,
}

impl Availability {
    pub fn ready() -> Self {
        Self { ready: true, reason: String::new() }
    }
    pub fn missing(reason: &str) -> Self {
        Self { ready: false, reason: reason.to_string() }
    }
}

pub struct SynthRequest<'a> {
    pub text: &'a str,
    pub voice_id: Option<&'a str>,
    pub pace: Option<f32>,
    pub cancel: &'a CancelToken,
}

pub trait SpeechEngine: Send + Sync {
    /// Stable machine name: `piper`, `kokoro`, ...
    fn id(&self) -> &'static str;
    fn label(&self) -> &'static str;
    /// The prefix of the voice ids this engine owns. `None`: it owns un-prefixed ids and is the fallback for the rest.
    fn voice_prefix(&self) -> Option<&'static str>;
    fn capabilities(&self) -> EngineCaps;
    fn footprint(&self) -> Footprint;
    fn availability(&self, host: &Host) -> Availability;
    /// Voices it can speak right now (empty when it cannot speak at all).
    fn voices(&self, host: &Host) -> Vec<SpeechVoice>;
    /// Can it speak THIS id? A saved preference for a voice whose file was never fetched must say no.
    fn can_speak(&self, host: &Host, voice_id: Option<&str>) -> bool;
    /// The whole clip as WAV bytes.
    fn synthesize(&self, host: &Host, req: &SynthRequest) -> Result<Vec<u8>, String>;
    /// Audio as it is produced. `sink` returns false to stop. The default delivers the whole clip as one chunk.
    fn synthesize_stream(&self, host: &Host, req: &SynthRequest, sink: &mut dyn FnMut(&[u8]) -> bool) -> Result<(), String> {
        let wav = self.synthesize(host, req)?;
        if req.cancel.is_cancelled() {
            return Err("cancelled".to_string());
        }
        if !wav.is_empty() {
            sink(&wav);
        }
        Ok(())
    }
    /// Give back memory. A no-op for an engine that holds none.
    fn unload(&self) {}
}

/// Every engine, in the order a picker should list them (the better answer first). The fallback (un-prefixed) engine
/// is last. Adding an engine is adding it here and implementing the trait.
pub fn engines() -> [&'static dyn SpeechEngine; 3] {
    [&crate::kokoro::KokoroEngine, &crate::windows_voice::WindowsVoiceEngine, &crate::speech::PiperEngine]
}

/// Which engine speaks this voice id, and with which id. Reproduces the original dispatch exactly.
pub fn route<'a>(engines: &[&'a dyn SpeechEngine], host: &Host, voice_id: Option<&str>) -> (&'a dyn SpeechEngine, Option<String>) {
    let owner = voice_id.and_then(|v| engines.iter().copied().find(|e| e.voice_prefix().is_some_and(|p| v.starts_with(p))));
    if let Some(engine) = owner {
        if engine.can_speak(host, voice_id) {
            return (engine, voice_id.map(str::to_string));
        }
    }
    let fallback = engines
        .iter()
        .copied()
        .find(|e| e.voice_prefix().is_none())
        .expect("there is always a fallback engine");
    // Piper has no idea what a prefixed id means and would silently use its own default speaker for it: say that
    // explicitly by clearing it. An id nobody owns passes through unchanged, as it always did.
    let passed = if owner.is_some() { None } else { voice_id.map(str::to_string) };
    (fallback, passed)
}

/// What the dispatcher calls: pick, check for a cancel, synthesize.
pub fn synthesize_routed(app: &tauri::AppHandle, text: &str, voice_id: Option<String>, pace: Option<f32>, cancel: &CancelToken) -> Result<Vec<u8>, String> {
    let host = Host { app: Some(app) };
    let all = engines();
    let (engine, voice) = route(&all, &host, voice_id.as_deref());
    if cancel.is_cancelled() {
        return Err("cancelled".to_string());
    }
    engine.synthesize(&host, &SynthRequest { text, voice_id: voice.as_deref(), pace, cancel })
}

// ---- the report -----------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub id: String,
    pub label: String,
    pub ready: bool,
    pub reason: String,
    pub capabilities: EngineCaps,
    pub footprint: Footprint,
    pub voice_count: usize,
}

pub fn describe(engines: &[&dyn SpeechEngine], host: &Host) -> Vec<EngineInfo> {
    engines
        .iter()
        .map(|e| {
            let a = e.availability(host);
            EngineInfo {
                id: e.id().to_string(),
                label: e.label().to_string(),
                ready: a.ready,
                reason: a.reason,
                capabilities: e.capabilities(),
                footprint: e.footprint(),
                voice_count: e.voices(host).len(),
            }
        })
        .collect()
}

/// What each installed engine can do and what it would cost, for Settings. Read-only.
#[tauri::command]
pub fn speech_engines(app: tauri::AppHandle) -> Vec<EngineInfo> {
    describe(&engines(), &Host { app: Some(&app) })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake {
        id: &'static str,
        prefix: Option<&'static str>,
        speaks: bool,
        streaming: bool,
    }

    impl SpeechEngine for Fake {
        fn id(&self) -> &'static str {
            self.id
        }
        fn label(&self) -> &'static str {
            self.id
        }
        fn voice_prefix(&self) -> Option<&'static str> {
            self.prefix
        }
        fn capabilities(&self) -> EngineCaps {
            EngineCaps { streaming: self.streaming, cancellable: false, resident: false, voice_selection: true, pace_control: true }
        }
        fn footprint(&self) -> Footprint {
            Footprint { download_mb: Some(10), disk_mb: Some(20), ram_mb: None }
        }
        fn availability(&self, _: &Host) -> Availability {
            if self.speaks { Availability::ready() } else { Availability::missing("needs a download") }
        }
        fn voices(&self, _: &Host) -> Vec<SpeechVoice> {
            if self.speaks {
                vec![SpeechVoice { id: format!("{}x", self.prefix.unwrap_or("")), label: "v".into(), group: "g".into(), region: "r".into() }]
            } else {
                Vec::new()
            }
        }
        fn can_speak(&self, _: &Host, _: Option<&str>) -> bool {
            self.speaks
        }
        fn synthesize(&self, _: &Host, req: &SynthRequest) -> Result<Vec<u8>, String> {
            Ok(format!("{}:{}", self.id, req.voice_id.unwrap_or("-")).into_bytes())
        }
    }

    const HOST: Host<'static> = Host { app: None };

    fn trio(kokoro_ok: bool, qwen_ok: bool) -> (Fake, Fake, Fake) {
        (
            Fake { id: "kokoro", prefix: Some("kokoro-"), speaks: kokoro_ok, streaming: false },
            Fake { id: "qwen3", prefix: Some("qwen3-"), speaks: qwen_ok, streaming: true },
            Fake { id: "piper", prefix: None, speaks: true, streaming: false },
        )
    }

    fn pick(all: &[&dyn SpeechEngine], id: Option<&str>) -> (String, Option<String>) {
        let (e, v) = route(all, &HOST, id);
        (e.id().to_string(), v)
    }

    #[test]
    fn an_unprefixed_id_goes_to_the_fallback_with_the_id_intact() {
        let (k, q, p) = trio(true, true);
        let all: [&dyn SpeechEngine; 3] = [&k, &q, &p];
        assert_eq!(pick(&all, Some("male-surrey")), ("piper".into(), Some("male-surrey".into())));
        assert_eq!(pick(&all, None), ("piper".into(), None));
    }

    #[test]
    fn a_prefixed_id_goes_to_its_owner_when_the_owner_can_speak_it() {
        let (k, q, p) = trio(true, true);
        let all: [&dyn SpeechEngine; 3] = [&k, &q, &p];
        assert_eq!(pick(&all, Some("kokoro-bella")), ("kokoro".into(), Some("kokoro-bella".into())));
        assert_eq!(pick(&all, Some("qwen3-aiden")), ("qwen3".into(), Some("qwen3-aiden".into())));
    }

    #[test]
    fn a_prefixed_id_its_owner_cannot_speak_falls_back_with_the_id_cleared() {
        let (k, q, p) = trio(false, true);
        let all: [&dyn SpeechEngine; 3] = [&k, &q, &p];
        assert_eq!(pick(&all, Some("kokoro-bella")), ("piper".into(), None));
        // ...and one engine being unavailable does not disturb another.
        assert_eq!(pick(&all, Some("qwen3-aiden")), ("qwen3".into(), Some("qwen3-aiden".into())));
    }

    #[test]
    fn an_id_nobody_owns_goes_to_the_fallback_unchanged() {
        let (k, _, p) = trio(true, true);
        let all: [&dyn SpeechEngine; 2] = [&k, &p];
        assert_eq!(pick(&all, Some("qwen3-aiden")), ("piper".into(), Some("qwen3-aiden".into())));
    }

    #[test]
    fn the_report_states_readiness_reasons_and_capabilities_for_every_engine() {
        let (k, q, p) = trio(false, true);
        let all: [&dyn SpeechEngine; 3] = [&k, &q, &p];
        let info = describe(&all, &HOST);
        assert_eq!(info.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), ["kokoro", "qwen3", "piper"]);
        assert!(!info[0].ready && info[0].reason == "needs a download" && info[0].voice_count == 0);
        assert!(info[1].ready && info[1].reason.is_empty() && info[1].capabilities.streaming);
        let json = serde_json::to_string(&info[1]).unwrap();
        assert!(json.contains("\"voiceSelection\":true") && json.contains("\"downloadMb\":10"), "{json}");
    }

    #[test]
    fn the_default_stream_delivers_the_whole_clip_as_one_chunk() {
        let (k, _, _) = trio(true, true);
        let cancel = CancelToken::new();
        let mut chunks: Vec<Vec<u8>> = Vec::new();
        k.synthesize_stream(&HOST, &SynthRequest { text: "hi", voice_id: Some("kokoro-bella"), pace: None, cancel: &cancel }, &mut |c| {
            chunks.push(c.to_vec());
            true
        })
        .unwrap();
        assert_eq!(chunks, vec![b"kokoro:kokoro-bella".to_vec()]);
    }

    #[test]
    fn a_cancelled_token_stops_a_stream_before_any_audio_is_delivered() {
        let (k, _, _) = trio(true, true);
        let cancel = CancelToken::new();
        cancel.cancel();
        let mut delivered = 0;
        let out = k.synthesize_stream(&HOST, &SynthRequest { text: "hi", voice_id: None, pace: None, cancel: &cancel }, &mut |_| {
            delivered += 1;
            true
        });
        assert_eq!(out, Err("cancelled".to_string()));
        assert_eq!(delivered, 0);
    }

    #[test]
    fn a_token_clone_cancels_the_original() {
        let a = CancelToken::new();
        let b = a.clone();
        assert!(!a.is_cancelled());
        b.cancel();
        assert!(a.is_cancelled());
    }

    #[test]
    fn the_real_registry_lists_the_better_engine_first_and_ends_with_the_fallback() {
        let all = engines();
        assert_eq!(all.iter().map(|e| e.id()).collect::<Vec<_>>(), ["kokoro", "windows", "piper"]);
        assert_eq!(all.last().unwrap().voice_prefix(), None);
        assert_eq!(all.iter().filter(|e| e.voice_prefix().is_none()).count(), 1, "exactly one fallback engine");
        // A prefix must never shadow another (they could not both own an id).
        assert_eq!(all[0].voice_prefix(), Some(crate::speech::REFINED_PREFIX));
        assert_eq!(all[1].voice_prefix(), Some(crate::windows_voice::WINDOWS_PREFIX));
        let (a, b) = (crate::speech::REFINED_PREFIX, crate::windows_voice::WINDOWS_PREFIX);
        assert!(!a.starts_with(b) && !b.starts_with(a));
    }
}
