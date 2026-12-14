//! File explorer for the right sidebar: one folder at a time, git status
//! letters, and name/content search. Everything is bounded so a huge repo
//! never stalls the UI thread for long: folders load lazily, listings and
//! searches are capped, and heavy folders (`.git`, `node_modules`, ...) are
//! never walked by the name search.

use crate::syscmd::{End, capture, spawn};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command};
use std::time::Duration;

pub const MAX_ENTRIES: usize = 3000;
pub const MAX_NAME_HITS: usize = 200;
pub const MAX_CONTENT_HITS: usize = 300;
const MAX_WALK: usize = 60_000;
const MAX_ENUM_BYTES: usize = 8 * 1024 * 1024;
const MAX_CONTENT_BYTES: usize = 512 * 1024;
const MAX_HITS_PER_FILE: usize = 5;
const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    "dist",
    "build",
    ".venv",
    "__pycache__",
    ".cache",
];

/// `rel` inside `root`, refusing `..` and absolute parts so the UI cannot
/// read outside the project it opened.
pub fn inside(root: &Path, rel: &str) -> Result<PathBuf> {
    let rel = rel.trim_start_matches('/');
    let root = root.canonicalize()?;
    let mut out = root.clone();
    for part in Path::new(rel).components() {
        match part {
            Component::Normal(name) => out.push(name),
            Component::CurDir => {}
            _ => bail!("path leaves the project"),
        }
    }
    let out = out.canonicalize()?;
    if !out.starts_with(&root) {
        bail!("path leaves the project");
    }
    Ok(out)
}

// Bound compressed bytes and decoded pixels separately. The WebView decodes
// raster images; source files (including HTML and SVG) are always plain text.
const TEXT_LIMIT: usize = 128 * 1024;
const IMAGE_LIMIT: usize = 2 * 1024 * 1024;

fn image_header(data: &[u8]) -> Option<(&'static str, u32, u32)> {
    let be16 = |p: &[u8]| u32::from(u16::from_be_bytes([p[0], p[1]]));
    let le16 = |p: &[u8]| u32::from(u16::from_le_bytes([p[0], p[1]]));
    if data.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") {
        let w = u32::from_be_bytes(data.get(16..20)?.try_into().ok()?);
        let h = u32::from_be_bytes(data.get(20..24)?.try_into().ok()?);
        return Some(("image/png", w, h));
    }
    if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        let size = data.get(6..10)?;
        return Some(("image/gif", le16(size), le16(&size[2..])));
    }
    if data.starts_with(b"RIFF") && data.get(8..12)? == b"WEBP" {
        let head = data.get(12..30)?;
        let (w, h) = match &head[..4] {
            b"VP8X" => {
                let dim = |p: &[u8]| 1 + u32::from_le_bytes([p[0], p[1], p[2], 0]);
                (dim(&head[12..]), dim(&head[15..]))
            }
            b"VP8 " => (le16(&head[14..]) & 0x3fff, le16(&head[16..]) & 0x3fff),
            b"VP8L" => (
                1 + (le16(&head[9..]) & 0x3fff),
                1 + ((le16(&head[10..]) >> 6) | (u32::from(head[12] & 15) << 10)),
            ),
            _ => return None,
        };
        return Some(("image/webp", w, h));
    }
    let mut rest = data.strip_prefix(b"\xff\xd8")?;
    while rest.first() == Some(&0xff) {
        rest = rest.strip_prefix(&[0xff])?;
        if rest.first() == Some(&0xff) {
            continue;
        }
        let marker = *rest.first()?;
        let len = be16(rest.get(1..3)?) as usize;
        if len < 2 {
            return None;
        }
        let segment = rest.get(1..=len)?;
        if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) {
            let dims = segment.get(3..7)?;
            return Some(("image/jpeg", be16(&dims[2..]), be16(dims)));
        }
        rest = &rest[len + 1..];
    }
    None
}

pub(crate) fn preview(root: &Path, rel: &str) -> Result<Value> {
    use std::io::Read;
    let path = inside(root, rel)?;
    let mut options = std::fs::File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        bail!("Preview requires a regular file");
    }
    let mut bytes = Vec::new();
    let mut reader = file.take((IMAGE_LIMIT + 1) as u64);
    reader
        .by_ref()
        .take((TEXT_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)?;
    if let Some((mime, width, height)) = image_header(&bytes) {
        if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 8_000_000 {
            bail!("Image exceeds the 8 megapixel preview limit");
        }
        if metadata.len() > IMAGE_LIMIT as u64 {
            bail!("Image exceeds the 2 MiB preview limit");
        }
        reader.read_to_end(&mut bytes)?;
        if bytes.len() > IMAGE_LIMIT {
            bail!("Image exceeds the 2 MiB preview limit");
        }
        return Ok(
            json!({"mime": mime, "data": crate::gui::base64(&bytes), "width": width, "height": height}),
        );
    }
    let truncated = bytes.len() > TEXT_LIMIT;
    bytes.truncate(TEXT_LIMIT);
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        Err(err) if truncated && err.error_len().is_none() => {
            std::str::from_utf8(&bytes[..err.valid_up_to()])?
        }
        Err(_) => bail!("Unsupported binary file or text encoding"),
    };
    if text.contains('\0') {
        bail!("Unsupported binary file or text encoding");
    }
    Ok(json!({"text":text, "truncated":truncated}))
}

/// One folder, folders first, names compared without case.
pub fn list(root: &Path, rel: &str) -> Result<Value> {
    let dir = inside(root, rel)?;
    let entries = std::fs::read_dir(&dir).with_context(|| format!("read {}", dir.display()))?;
    let mut rows: Vec<(bool, String, Value)> = Vec::new();
    let mut truncated = false;
    for entry in entries.flatten() {
        if rows.len() >= MAX_ENTRIES {
            truncated = true;
            break;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let kind = entry.file_type().ok();
        let link = kind.as_ref().is_some_and(|k| k.is_symlink());
        let is_dir = if link {
            entry.path().is_dir()
        } else {
            kind.as_ref().is_some_and(|k| k.is_dir())
        };
        let path = if rel.trim_matches('/').is_empty() {
            name.clone()
        } else {
            format!("{}/{}", rel.trim_matches('/'), name)
        };
        rows.push((
            is_dir,
            name.to_lowercase(),
            json!({
                "name": name,
                "path": path,
                "dir": is_dir,
                "link": link,
            }),
        ));
    }
    rows.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    Ok(json!({
        "path": rel.trim_matches('/'),
        "entries": rows.into_iter().map(|r| r.2).collect::<Vec<_>>(),
        "truncated": truncated,
    }))
}

fn git_command(root: &Path) -> Command {
    let mut command = crate::syscmd::command("git");
    command.arg("-C").arg(root);
    command
}

fn git(root: &Path, args: &[&str], timeout: Duration) -> Option<Vec<u8>> {
    let child = spawn(git_command(root).args(args)).ok()?;
    let out = capture(child, timeout, MAX_ENUM_BYTES, None).ok()?;
    matches!(out.end, End::Exited(status) if status.success()).then_some(out.stdout)
}

/// Git status relative to the open folder as `{path: letter}` plus the ignored
/// paths (folders are reported once, not walked). Empty outside a repo.
pub fn status(root: &Path) -> Value {
    let Some(raw) = git(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--ignored=matching",
            "--untracked-files=normal",
            "--",
            ".",
        ],
        Duration::from_secs(4),
    ) else {
        return json!({ "repo": false, "status": {}, "ignored": [] });
    };
    // Porcelain v1 always emits paths relative to the checkout, not the cwd.
    let prefix = if root.join(".git").exists() {
        String::new()
    } else {
        let bytes = git(
            root,
            &["rev-parse", "--show-prefix"],
            Duration::from_secs(1),
        )
        .unwrap_or_default();
        String::from_utf8_lossy(&bytes)
            .trim_end_matches(['\r', '\n'])
            .to_owned()
    };
    let text = String::from_utf8_lossy(&raw);
    let mut map: HashMap<String, String> = HashMap::new();
    let mut ignored = Vec::new();
    let mut parts = text.split('\0');
    while let Some(item) = parts.next() {
        if item.len() < 4 {
            continue;
        }
        let code = &item[..2];
        if code.contains(['R', 'C']) {
            // Rename/copy: the old name follows as its own field.
            let _ = parts.next();
        }
        let Some(path) = item[3..].strip_prefix(&prefix) else {
            continue;
        };
        let path = path.trim_end_matches('/').to_owned();
        if code == "!!" {
            ignored.push(path);
            continue;
        }
        let letter = match code {
            "??" => "U",
            "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU" => "C",
            c if c.contains('D') => "D",
            c if c.contains('A') => "A",
            c if c.contains('R') => "R",
            _ => "M",
        };
        map.insert(path, letter.to_string());
    }
    json!({ "repo": true, "status": map, "ignored": ignored })
}

/// Subsequence match with a score: consecutive letters and a hit in the file
/// name beat letters scattered over the path. None when it does not match.
#[cfg_attr(not(test), allow(dead_code))]
pub fn fuzzy_score(path: &str, query: &str) -> Option<i64> {
    score_name(path, &name_needle(query))
}

fn name_needle(query: &str) -> Vec<char> {
    query
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

fn score_name(path: &str, needle: &[char]) -> Option<i64> {
    if needle.is_empty() {
        return Some(0);
    }
    let hay: Vec<char> = path.to_lowercase().chars().collect();
    let name_start = path
        .rfind('/')
        .map(|i| path[..=i].chars().count())
        .unwrap_or(0);
    let mut score = 0i64;
    let mut at = 0usize;
    let mut last: Option<usize> = None;
    for ch in needle {
        let found = (at..hay.len()).find(|&i| hay[i] == *ch)?;
        score += 10;
        if last.is_some_and(|l| l + 1 == found) {
            score += 15;
        }
        if found >= name_start {
            score += 8;
        }
        if found == name_start || (found > 0 && matches!(hay[found - 1], '/' | '-' | '_' | '.')) {
            score += 10;
        }
        last = Some(found);
        at = found + 1;
    }
    score -= (hay.len() as i64) / 8;
    Some(score)
}

fn all_files(root: &Path) -> Result<(Vec<String>, bool)> {
    let child = spawn(git_command(root).env("LC_ALL", "C").args([
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
    ]))
    .context("start git ls-files")?;
    let out = capture(
        child,
        Duration::from_secs(5),
        MAX_ENUM_BYTES,
        Some(MAX_WALK),
    )?;
    let truncated = matches!(out.end, End::OutputLimit);
    if truncated || matches!(out.end, End::Exited(status) if status.success()) {
        let paths = out
            .stdout
            .split_inclusive(|&byte| byte == 0)
            .filter_map(|path| path.strip_suffix(&[0]))
            .map(|path| String::from_utf8_lossy(path).into_owned())
            .collect();
        return Ok((paths, truncated));
    }
    // Git uses exit 128 for several unrelated failures. Only its discovery
    // diagnostic permits a walk without Git's ignore rules.
    if matches!(out.end, End::Exited(status) if status.code() == Some(128))
        && out
            .stderr
            .starts_with(b"fatal: not a git repository (or any parent")
    {
        // Git can also report failed discovery when repository metadata is
        // damaged. Do not bypass ignore rules if a checkout marker exists.
        let root = root.canonicalize()?;
        for dir in root.ancestors() {
            match dir.join(".git").symlink_metadata() {
                Ok(_) => return Err(out.failure("git ls-files")),
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(err) => return Err(err).context("inspect Git checkout marker"),
            }
        }
        return walk_files(&root, MAX_WALK);
    }
    Err(out.failure("git ls-files"))
}

fn walk_files(root: &Path, limit: usize) -> Result<(Vec<String>, bool)> {
    let mut out = Vec::new();
    let mut stack = vec![PathBuf::new()];
    let mut remaining = limit;
    while let Some(rel) = stack.pop() {
        if remaining == 0 {
            return Ok((out, true));
        }
        let dir = root.join(&rel);
        let entries = std::fs::read_dir(&dir).with_context(|| format!("read {}", dir.display()))?;
        for entry in entries {
            if remaining == 0 {
                return Ok((out, true));
            }
            remaining -= 1;
            let entry = entry.with_context(|| format!("read {}", dir.display()))?;
            let kind = entry
                .file_type()
                .with_context(|| format!("inspect {}", entry.path().display()))?;
            let name = entry.file_name();
            if kind.is_dir() {
                if !name.to_str().is_some_and(|name| SKIP_DIRS.contains(&name)) {
                    stack.push(rel.join(name));
                }
            } else {
                out.push(rel.join(name).to_string_lossy().into_owned());
            }
        }
    }
    Ok((out, false))
}

/// "Names": fuzzy file-name search over the checkout's files.
pub fn search_names(root: &Path, query: &str) -> Result<Value> {
    let query = query.trim();
    let needle = name_needle(query);
    let (paths, truncated) = all_files(root)?;
    let mut hits: Vec<(i64, String)> = paths
        .into_iter()
        .filter_map(|path| score_name(&path, &needle).map(|score| (score, path)))
        .collect();
    hits.sort_unstable_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.len().cmp(&b.1.len()))
            .then_with(|| a.1.cmp(&b.1))
    });
    let total = hits.len();
    hits.truncate(MAX_NAME_HITS);
    Ok(json!({
        "query": query,
        "total": total,
        "truncated": truncated || total > MAX_NAME_HITS,
        "results": hits.into_iter().map(|(_, path)| json!({ "path": path })).collect::<Vec<_>>(),
    }))
}

/// "Contents": literal, case-insensitive text search. ripgrep when installed,
/// else `git grep`, both capped and time-limited.
pub fn search_contents(root: &Path, query: &str) -> Result<Value> {
    let query = query.trim();
    if query.chars().count() < 2 {
        return Ok(json!({ "query": query, "results": [], "total": 0, "truncated": false }));
    }
    let child = spawn(crate::syscmd::command("rg").current_dir(root).args([
        "--no-config",
        "--null",
        "--with-filename",
        "-n",
        "-i",
        "-F",
        "--no-heading",
        "--color=never",
        "--max-columns=300",
        "--max-filesize=2M",
        "--max-count",
        &(MAX_HITS_PER_FILE + 1).to_string(),
        "-e",
        query,
    ]));
    match child {
        Ok(child) => content_results(child, query, b':', "rg"),
        Err(err) if err.kind() == io::ErrorKind::NotFound => git_grep(root, query),
        Err(err) => Err(err).context("start rg"),
    }
}

fn git_grep(root: &Path, query: &str) -> Result<Value> {
    let child = spawn(git_command(root).args([
        "grep",
        "-H",
        "-n",
        "-z",
        "-i",
        "-I",
        "-F",
        "--color=never",
        "--no-heading",
        "--no-break",
        "--no-column",
        "--no-full-name",
        "--untracked",
        "--max-count",
        &(MAX_HITS_PER_FILE + 1).to_string(),
        "-e",
        query,
        "--",
        ".",
    ]))
    .context("start git grep")?;
    content_results(child, query, 0, "git grep")
}

fn content_results(child: Child, query: &str, separator: u8, command: &str) -> Result<Value> {
    let out = capture(child, Duration::from_secs(6), MAX_CONTENT_BYTES, None)?;
    let capped = match out.end {
        End::Exited(status) if matches!(status.code(), Some(0 | 1)) => false,
        End::Exited(_) => return Err(out.failure(command)),
        End::OutputLimit | End::TimeLimit => true,
    };
    let (results, truncated) = parse_content(&out.stdout, separator)?;
    Ok(json!({
        "query": query,
        "total": results.len(),
        "results": results,
        "truncated": capped || truncated,
    }))
}

fn parse_content(mut raw: &[u8], separator: u8) -> Result<(Vec<Value>, bool)> {
    let mut results = Vec::new();
    let mut truncated = false;
    let mut last_path = &[][..];
    let mut file_hits = 0;
    // Both tools terminate the path with NUL; only the text ends in LF. Git
    // also uses NUL after the line number, while ripgrep uses a colon.
    while let Some(path_end) = raw.iter().position(|&byte| byte == 0) {
        let path = &raw[..path_end];
        let line = &raw[path_end + 1..];
        let Some(end) = line.iter().position(|&byte| byte == b'\n') else {
            break;
        };
        raw = &line[end + 1..];
        if results.len() == MAX_CONTENT_HITS {
            return Ok((results, true));
        }
        if path != last_path {
            last_path = path;
            file_hits = 0;
        }
        if file_hits == MAX_HITS_PER_FILE {
            truncated = true;
            continue;
        }
        file_hits += 1;
        let line = &line[..end];
        let number_end = line
            .iter()
            .position(|&byte| byte == separator)
            .context("missing search line number")?;
        let num: u64 = std::str::from_utf8(&line[..number_end])?.parse()?;
        let preview: String = String::from_utf8_lossy(&line[number_end + 1..])
            .trim()
            .chars()
            .take(200)
            .collect();
        results
            .push(json!({ "path": String::from_utf8_lossy(path), "line": num, "text": preview }));
    }
    Ok((results, truncated))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("omnix-files-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_path_cannot_leave_the_project() {
        let root = crate::control::TestDir::new("omnix-inside");
        let project = root.join("project");
        let leaf = project.join("src");
        std::fs::create_dir_all(&leaf).unwrap();
        assert_eq!(
            inside(&project, "/src").unwrap(),
            leaf.canonicalize().unwrap()
        );
        assert!(inside(&project, "src/../../etc").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&root, project.join("outside")).unwrap();
            assert!(inside(&project, "outside").is_err());
        }
    }

    #[test]
    fn previews_are_bounded_and_project_local() {
        let root = crate::control::TestDir::new("omnix-preview");
        let file = root.join("sample");
        std::fs::write(&file, format!("{}é", "x".repeat(TEXT_LIMIT - 1))).unwrap();
        let value = preview(&root, "sample").unwrap();
        assert_eq!(value["text"].as_str().unwrap().len(), TEXT_LIMIT - 1);
        assert_eq!(value["truncated"], true);
        std::fs::write(&file, b"abc\0def").unwrap();
        assert!(preview(&root, "sample").is_err());
        assert!(preview(&root, "..").is_err());
        assert!(preview(&root, ".").is_err());
        let mut image = include_bytes!("../app/logo.png").to_vec();
        std::fs::write(&file, &image).unwrap();
        let value = preview(&root, "sample").unwrap();
        assert_eq!(value["mime"], "image/png");
        assert!(value["data"].as_str().unwrap().starts_with("iVBOR"));
        image.resize(IMAGE_LIMIT + 1, 0);
        std::fs::write(&file, &image).unwrap();
        assert!(preview(&root, "sample").is_err());
        image[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        std::fs::write(&file, &image[..24]).unwrap();
        assert!(preview(&root, "sample").is_err());
        assert_eq!(
            image_header(b"\xff\xd8\xff\xe0\0\x02\xff\xc2\0\x07\x08\0\x10\0\x20"),
            Some(("image/jpeg", 32, 16))
        );
        assert_eq!(
            image_header(b"GIF89a\x20\0\x10\0"),
            Some(("image/gif", 32, 16))
        );
        assert_eq!(image_header(b"\xff\xd8\xff\xe0\xff\xff"), None);
        assert_eq!(
            image_header(b"RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0\x1f\0\0\x0f\0\0"),
            Some(("image/webp", 32, 16))
        );
        std::fs::write(&file, b"safe plain text").unwrap();
        let folder = root.join("nested");
        std::fs::create_dir(&folder).unwrap();
        assert!(preview(&folder, "../sample").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&file, folder.join("escape")).unwrap();
            assert!(preview(&folder, "escape").is_err());
        }
    }

    #[test]
    fn folders_come_first_then_names_without_case() {
        let root = temp("list");
        std::fs::create_dir_all(root.join("zeta")).unwrap();
        std::fs::create_dir_all(root.join("Alpha")).unwrap();
        std::fs::write(root.join("b.txt"), "x").unwrap();
        std::fs::write(root.join("A.md"), "x").unwrap();
        let out = list(&root, "").unwrap();
        let names: Vec<&str> = out["entries"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["Alpha", "zeta", "A.md", "b.txt"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_name_hit_beats_scattered_letters() {
        let near = fuzzy_score("src/gui.rs", "gui").unwrap();
        let far = fuzzy_score("great/unused/index.rs", "gui").unwrap();
        assert!(near > far, "{near} vs {far}");
        assert!(fuzzy_score("src/gui.rs", "xyz").is_none());
    }

    #[test]
    fn status_letters_and_search_work_in_a_repo() {
        let root = temp("git");
        let git = |args: &[&str]| {
            crate::syscmd::command("git")
                .arg("-C")
                .arg(&root)
                .args(["-c", "user.email=t@e", "-c", "user.name=t"])
                .args(args)
                .output()
                .unwrap()
        };
        git(&["init", "-q"]);
        std::fs::write(root.join(".gitignore"), "secret/\n").unwrap();
        std::fs::write(root.join("kept.txt"), "hello world\n").unwrap();
        std::fs::create_dir(root.join("nested")).unwrap();
        std::fs::write(root.join("nested/inside.txt"), "one").unwrap();
        git(&["add", "."]);
        git(&["commit", "-qm", "i"]);
        std::fs::write(root.join("kept.txt"), "hello again\n").unwrap();
        std::fs::write(root.join("nested/inside.txt"), "two").unwrap();
        let nested = status(&root.join("nested"));
        assert_eq!(nested["status"], json!({"inside.txt": "M"}));
        std::fs::write(root.join("new.txt"), "fresh\n").unwrap();
        std::fs::create_dir_all(root.join("secret")).unwrap();
        std::fs::write(root.join("secret/key.txt"), "hello\n").unwrap();
        let st = status(&root);
        assert_eq!(st["status"]["kept.txt"], "M");
        assert_eq!(st["status"]["new.txt"], "U");
        assert!(
            st["ignored"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p == "secret")
        );
        let names = search_names(&root, "new").unwrap();
        assert_eq!(names["truncated"], false);
        assert_eq!(names["results"][0]["path"], "new.txt");
        #[cfg(unix)]
        let match_name = "notes:old.txt";
        #[cfg(not(unix))]
        let match_name = "notes-old.txt";
        std::fs::write(root.join(match_name), "HELLO: new notes\n").unwrap();
        for found in [search_contents(&root, "HELLO"), git_grep(&root, "HELLO")] {
            let found = found.unwrap();
            assert_eq!(found["truncated"], false);
            let rows = found["results"].as_array().unwrap();
            assert!(rows.iter().any(|row| row["path"] == "kept.txt"));
            assert!(
                !rows
                    .iter()
                    .any(|row| row["path"].as_str().unwrap().starts_with("secret"))
            );
            assert!(
                rows.contains(
                    &json!({ "path": match_name, "line": 1, "text": "HELLO: new notes" })
                )
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn name_search_does_not_bypass_ignore_rules_after_git_error() {
        let root = crate::control::TestDir::new("omnix-files-bad-index");
        assert!(
            git_command(&root)
                .args(["init", "-q"])
                .status()
                .unwrap()
                .success()
        );
        let nested = root.join("nested");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(root.join(".gitignore"), "secret.txt\n").unwrap();
        std::fs::write(nested.join("secret.txt"), "private notes\n").unwrap();
        assert_eq!(search_names(&nested, "secret").unwrap()["total"], 0);
        std::fs::write(root.join(".git/index"), [b'x'; 64]).unwrap();
        assert!(search_names(&nested, "secret").is_err());

        std::fs::remove_file(root.join(".git/HEAD")).unwrap();
        assert!(search_names(&nested, "secret").is_err());
    }

    #[test]
    fn non_repo_name_search_counts_directories_and_skipped_entries() {
        let root = crate::control::TestDir::new("omnix-files-no-repo");
        std::fs::create_dir_all(root.join("empty")).unwrap();
        std::fs::create_dir_all(root.join("node_modules")).unwrap();
        std::fs::write(root.join("node_modules/a.txt"), "example\n").unwrap();
        let (files, truncated) = walk_files(&root, 1).unwrap();
        assert!(truncated);
        assert!(files.is_empty());

        for name in ["b.txt", "a.txt"] {
            std::fs::write(root.join(name), "example\n").unwrap();
        }
        let found = search_names(&root, "TXT").unwrap();
        assert_eq!(
            found["results"],
            json!([{ "path": "a.txt" }, { "path": "b.txt" }])
        );
        assert_eq!(found["truncated"], false);
    }

    #[test]
    fn content_search_reports_global_and_per_file_result_limits() {
        let mut raw = Vec::new();
        for i in 0..MAX_CONTENT_HITS {
            raw.extend(format!("notes-{i}.txt\0{}:example\n", i + 1).bytes());
        }
        assert!(!parse_content(&raw, b':').unwrap().1);
        raw.extend_from_slice(b"extra.txt\x001:example\n");
        let (rows, truncated) = parse_content(&raw, b':').unwrap();
        assert_eq!(rows.len(), MAX_CONTENT_HITS);
        assert!(truncated);

        let root = crate::control::TestDir::new("omnix-files-content-limit");
        assert!(
            git_command(&root)
                .args(["init", "-q"])
                .status()
                .unwrap()
                .success()
        );
        std::fs::write(
            root.join("notes.txt"),
            "example\n".repeat(MAX_HITS_PER_FILE + 1),
        )
        .unwrap();
        let found = git_grep(&root, "example").unwrap();
        assert_eq!(found["total"], MAX_HITS_PER_FILE);
        assert_eq!(found["truncated"], true);
    }

    #[cfg(unix)]
    #[test]
    fn capped_capture_retains_output_and_distinguishes_timeout() {
        let child = || {
            spawn(crate::syscmd::command("sh").args(["-c", "printf 'a.txt\\0b.txt\\0'"])).unwrap()
        };
        let timeout = Duration::from_secs(2);
        let out = capture(child(), timeout, 8, None).unwrap();
        assert!(matches!(out.end, End::OutputLimit));
        assert_eq!(out.stdout, b"a.txt\0b.");
        let out = capture(child(), timeout, 32, Some(1)).unwrap();
        assert!(matches!(out.end, End::OutputLimit));
        assert_eq!(out.stdout, b"a.txt\0");

        let child = spawn(crate::syscmd::command("sleep").arg("10")).unwrap();
        let out = capture(child, Duration::ZERO, 32, None).unwrap();
        assert!(matches!(out.end, End::TimeLimit));
    }
}
