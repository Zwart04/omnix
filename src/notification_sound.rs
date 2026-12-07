//! A short notification played on the system output, independent of WebView focus.
use anyhow::{Result, bail};

const RATE: u32 = 48_000;

pub fn play(preset: &str) -> Result<()> {
    let notes: &[(f32, u32, u32)] = match preset {
        "soft" => &[(523.25, 0, 140), (659.25, 125, 220)],
        "clear" => &[(783.99, 0, 100), (1046.50, 120, 170)],
        "bell" => &[(659.25, 0, 360), (1318.51, 0, 115), (987.77, 105, 255)],
        _ => bail!("Unknown notification sound"),
    };
    let wav = wave(notes, preset == "bell");
    play_wave(&wav)
}

fn wave(notes: &[(f32, u32, u32)], bell: bool) -> Vec<u8> {
    let frames = notes
        .iter()
        .map(|(_, start, duration)| start + duration)
        .max()
        .unwrap()
        * RATE
        / 1000;
    let size = frames * 2;
    let mut data = Vec::with_capacity(44 + size as usize);
    data.extend(b"RIFF");
    data.extend((36 + size).to_le_bytes());
    data.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0"); // PCM, mono
    data.extend(RATE.to_le_bytes());
    data.extend((2 * RATE).to_le_bytes());
    data.extend(b"\x02\0\x10\0data"); // 16-bit
    data.extend(size.to_le_bytes());
    for frame in 0..frames {
        let ms = frame as f32 * (1000.0 / RATE as f32);
        let mut sample = 0.0;
        for &(frequency, start, duration) in notes {
            let t = ms - start as f32;
            let length = duration as f32;
            if t < 0.0 || t >= length {
                continue;
            }
            let fade = (t / 8.0).min(1.0) * (1.0 - t / length).powi(2);
            let level = if bell && frequency > 1000.0 {
                0.065
            } else {
                0.25
            };
            sample += (std::f32::consts::TAU * frequency * t * 0.001).sin() * fade * level;
        }
        data.extend(((sample * i16::MAX as f32) as i16).to_le_bytes());
    }
    data
}

#[cfg(windows)]
fn play_wave(wav: &[u8]) -> Result<()> {
    #[link(name = "winmm")]
    unsafe extern "system" {
        fn PlaySoundW(data: *const u8, module: *mut std::ffi::c_void, flags: u32) -> i32;
    }
    // SND_MEMORY | SND_NODEFAULT, synchronous: the buffer lives until playback returns.
    if unsafe { PlaySoundW(wav.as_ptr(), std::ptr::null_mut(), 0x0006) } == 0 {
        bail!("Windows could not play the sound on the default output");
    }
    Ok(())
}

#[cfg(not(windows))]
fn play_wave(wav: &[u8]) -> Result<()> {
    use std::fs::OpenOptions;
    use std::io::{ErrorKind, Write};
    use std::process::Stdio;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Clip(std::path::PathBuf);
    impl Drop for Clip {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    let path = std::env::temp_dir().join(format!(
        "omnix-sound-{}-{}.wav",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    let clip = Clip(path);
    file.write_all(wav)?;
    drop(file);

    let players: &[(&str, &[&str])] = if cfg!(target_os = "macos") {
        &[("/usr/bin/afplay", &[])]
    } else {
        &[("pw-play", &[]), ("paplay", &[]), ("aplay", &["-q"])]
    };
    let mut failure = None;
    for (program, args) in players {
        let child = crate::syscmd::command(program)
            .args(*args)
            .arg(&clip.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        let mut child = match child {
            Ok(child) => child,
            Err(err) if err.kind() == ErrorKind::NotFound => continue,
            Err(err) => return Err(err.into()),
        };
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(status) = child.try_wait()? {
                if status.success() {
                    return Ok(());
                }
                failure = Some(format!("{program}: {status}"));
                break;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                bail!("{program} did not finish playing; check the default audio output");
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    bail!(
        "{}",
        failure
            .as_deref()
            .unwrap_or("No system audio player found (pw-play, paplay, or aplay)")
    )
}
