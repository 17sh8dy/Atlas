//! Windows voices: the speech voices installed with Windows (on most English PCs: David, Zira, Mark), as a third
//! speech engine behind the [`SpeechEngine`](crate::speech_engine::SpeechEngine) seam.
//!
//! ## Why, after `speech.rs` rejected the OS voices
//!
//! `speech.rs` chose Piper over SAPI because the Windows voices on a typical PC are all American and a British voice
//! needs a language pack. That still decides the DEFAULT. But Brandon's original "JARVIS" (a 2025 Python script using
//! pyttsx3 → SAPI5) spoke with Microsoft David, and that voice is on this PC already. Offering the installed voices as a
//! choice costs nothing to download and gives that voice back. (Forensics: docs/DESIGN-2.10-speech-engines.md, "Jarvis".)
//!
//! ## What Atlas does NOT do
//!
//! It ships none of these voices. No voice file or engine DLL is bundled, copied or redistributed: Windows provides
//! them, Atlas asks Windows to speak. A PC without them simply lists none. Nothing goes over the network.
//!
//! ## How
//!
//! `Windows.Media.SpeechSynthesis.SpeechSynthesizer` (the OneCore voices). It returns a whole WAV clip, which is
//! exactly what the renderer plays (it decodes any WAV). Voice ids are `windows-` + the voice token's last segment,
//! lower-cased (e.g. `windows-mstts_v110_enus_davidm`), so they can never collide with Piper or Kokoro ids.
//! Pace is Atlas's length scale (bigger = slower); Windows takes a speaking rate (bigger = faster), so it is inverted.
use crate::speech::SpeechVoice;
use crate::speech_engine::{Availability, EngineCaps, Footprint, Host, SpeechEngine, SynthRequest};

pub const WINDOWS_PREFIX: &str = "windows-";

/// The id Atlas uses for a Windows voice token id (`HKEY_LOCAL_MACHINE\...\Tokens\MSTTS_V110_enUS_DavidM`).
pub fn voice_id_for(token: &str) -> String {
    let last = token.rsplit(['\\', '/']).next().unwrap_or(token);
    let slug: String = last.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').collect::<String>().to_ascii_lowercase();
    format!("{WINDOWS_PREFIX}{slug}")
}

/// "Microsoft David" → "David". The picker's group already says these are Windows voices.
pub fn label_for(display_name: &str) -> String {
    let name = display_name.trim();
    let name = name.strip_prefix("Microsoft ").unwrap_or(name);
    // Some SAPI-era names carry " Desktop" or " - English (United States)".
    let name = name.split(" - ").next().unwrap_or(name);
    name.strip_suffix(" Desktop").unwrap_or(name).trim().to_string()
}

/// Atlas's default pace (`DEFAULT_SPEECH.pace`), tuned for Piper. For a Windows voice it means Windows' own natural
/// speed, which is what the original JARVIS script used (pyttsx3 rate 200 = SAPI's normal rate; measured 2026-11-17:
/// same clip lengths to 0.01 s).
const DEFAULT_PACE: f64 = 1.06;

/// Atlas's pace (a length scale, bigger = slower) as a Windows speaking rate (1.0 = natural, bigger = faster).
pub fn rate_for(pace: Option<f32>) -> f64 {
    let scale = pace.map_or(DEFAULT_PACE, |p| p.clamp(0.5, 2.0) as f64);
    (DEFAULT_PACE / scale).clamp(0.5, 2.0)
}

#[cfg(windows)]
mod native {
    use super::*;
    use windows::core::HSTRING;
    use windows::Media::SpeechSynthesis::{SpeechSynthesizer, VoiceInformation};
    use windows::Storage::Streams::DataReader;

    pub fn installed() -> Vec<(VoiceInformation, SpeechVoice)> {
        let Ok(all) = SpeechSynthesizer::AllVoices() else { return Vec::new() };
        let mut out = Vec::new();
        for v in all {
            let (Ok(id), Ok(name), Ok(lang)) = (v.Id(), v.DisplayName(), v.Language()) else { continue };
            let voice = SpeechVoice {
                id: voice_id_for(&id.to_string_lossy()),
                label: label_for(&name.to_string_lossy()),
                group: "windows".to_string(),
                region: lang.to_string_lossy(),
            };
            out.push((v, voice));
        }
        out
    }

    pub fn synthesize(text: &str, voice_id: Option<&str>, pace: Option<f32>) -> Result<Vec<u8>, String> {
        let fail = |e: windows::core::Error| format!("Windows could not speak that: {}", e.message());
        let synth = SpeechSynthesizer::new().map_err(fail)?;
        if let Some(wanted) = voice_id {
            let found = installed().into_iter().find(|(_, v)| v.id == wanted).map(|(info, _)| info);
            let info = found.ok_or_else(|| "That Windows voice is not installed on this PC.".to_string())?;
            synth.SetVoice(&info).map_err(fail)?;
        }
        if let Ok(options) = synth.Options() {
            let _ = options.SetSpeakingRate(rate_for(pace));
        }
        let stream = synth.SynthesizeTextToStreamAsync(&HSTRING::from(text)).map_err(fail)?.get().map_err(fail)?;
        let size = stream.Size().map_err(fail)? as u32;
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0).map_err(fail)?).map_err(fail)?;
        reader.LoadAsync(size).map_err(fail)?.get().map_err(fail)?;
        let mut wav = vec![0u8; size as usize];
        reader.ReadBytes(&mut wav).map_err(fail)?;
        Ok(wav)
    }
}

#[cfg(not(windows))]
mod native {
    use super::*;
    pub fn installed() -> Vec<((), SpeechVoice)> {
        Vec::new()
    }
    pub fn synthesize(_: &str, _: Option<&str>, _: Option<f32>) -> Result<Vec<u8>, String> {
        Err("Windows voices exist only on Windows.".to_string())
    }
}

/// The voices Windows can speak right now.
pub fn voices() -> Vec<SpeechVoice> {
    native::installed().into_iter().map(|(_, v)| v).collect()
}

pub struct WindowsVoiceEngine;

impl SpeechEngine for WindowsVoiceEngine {
    fn id(&self) -> &'static str {
        "windows"
    }
    fn label(&self) -> &'static str {
        "Windows voices"
    }
    fn voice_prefix(&self) -> Option<&'static str> {
        Some(WINDOWS_PREFIX)
    }
    fn capabilities(&self) -> EngineCaps {
        EngineCaps { streaming: false, cancellable: false, resident: true, voice_selection: true, pace_control: true }
    }
    fn footprint(&self) -> Footprint {
        // Part of Windows: nothing to download, nothing on disk that Atlas put there.
        Footprint { download_mb: Some(0), disk_mb: Some(0), ram_mb: None }
    }
    fn availability(&self, _host: &Host) -> Availability {
        if voices().is_empty() {
            Availability::missing("No Windows voices are installed on this PC.")
        } else {
            Availability::ready()
        }
    }
    fn voices(&self, _host: &Host) -> Vec<SpeechVoice> {
        voices()
    }
    fn can_speak(&self, _host: &Host, voice_id: Option<&str>) -> bool {
        voice_id.is_some_and(|id| voices().iter().any(|v| v.id == id))
    }
    fn synthesize(&self, _host: &Host, req: &SynthRequest) -> Result<Vec<u8>, String> {
        native::synthesize(req.text, req.voice_id, req.pace)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_labels_and_rates() {
        assert_eq!(
            voice_id_for(r"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens\MSTTS_V110_enUS_DavidM"),
            "windows-mstts_v110_enus_davidm"
        );
        assert_eq!(label_for("Microsoft David"), "David");
        assert_eq!(label_for("Microsoft David Desktop - English (United States)"), "David");
        assert_eq!(rate_for(None), 1.0);
        assert!((rate_for(Some(1.06)) - 1.0).abs() < 1e-6, "Atlas's default pace is Windows' natural speed");
        assert!(rate_for(Some(1.25)) < 1.0, "a longer length scale is a slower rate");
        assert!(rate_for(Some(0.8)) > 1.0);
        assert_eq!(rate_for(Some(100.0)), 0.53);
    }

    /// On a Windows PC with voices installed (this one has David, Mark and Zira), they are listed and one speaks a
    /// real WAV. Skipped quietly where Windows has none.
    #[cfg(windows)]
    #[test]
    fn installed_voices_are_listed_and_speak_a_wav() {
        let all = voices();
        if all.is_empty() {
            return;
        }
        assert!(all.iter().all(|v| v.id.starts_with(WINDOWS_PREFIX) && v.group == "windows"));
        let wav = native::synthesize("Okay, I made the folder.", Some(&all[0].id), None).unwrap();
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert!(wav.len() > 10_000, "a real clip, not a header: {} bytes", wav.len());
        // An id that is not installed is refused, never spoken in some other voice.
        assert!(native::synthesize("x", Some("windows-not_a_voice"), None).is_err());
    }

    /// Listening samples: `ATLAS_VOICE_SAMPLES=<dir> cargo test --lib windows_voice_samples -- --ignored --nocapture`
    /// writes one WAV per installed voice and sentence.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn windows_voice_samples() {
        let dir = std::path::PathBuf::from(std::env::var("ATLAS_VOICE_SAMPLES").expect("set ATLAS_VOICE_SAMPLES"));
        std::fs::create_dir_all(&dir).unwrap();
        let lines = [
            "Okay, I made the folder.",
            "I found three large files in your Downloads folder, and the biggest one is an old installer.",
            "Before I delete anything I will show you exactly what is in the list, and you can say no at any point.",
        ];
        for v in voices() {
            println!("{} | {} | {}", v.id, v.label, v.region);
            for (i, line) in lines.iter().enumerate() {
                let wav = native::synthesize(line, Some(&v.id), None).unwrap();
                std::fs::write(dir.join(format!("{}-{}.wav", v.label.to_lowercase(), i + 1)), wav).unwrap();
            }
        }
    }
}
