//! File explorer for the right sidebar: one folder at a time, git status
//! letters, and name/content search. Everything is bounded so a huge repo
//! never stalls the UI thread for long: folders load lazily, listings and
//! searches are capped, and heavy folders (`.git`, `node_modules`, ...) are
//! never walked by the name search.

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

pub const MAX_ENTRIES: usize = 3000;
pub const MAX_NAME_HITS: usize = 200;
pub const MAX_CONTENT_HITS: usize = 300;
const MAX_WALK: usize = 60_000;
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

fn git(root: &Path, args: &[&str], timeout: Duration) -> Option<Vec<u8>> {
    let mut child = crate::syscmd::command("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + timeout;
    let mut out = Vec::new();
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        use std::io::Read;
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if let Ok(buf) = reader.join() {
                    out = buf;
                }
                return status.success().then_some(out);
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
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
pub fn fuzzy_score(path: &str, query: &str) -> Option<i64> {
    let hay: Vec<char> = path.to_lowercase().chars().collect();
    let needle: Vec<char> = query
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if needle.is_empty() {
        return Some(0);
    }
    let name_start = path
        .rfind('/')
        .map(|i| path[..=i].chars().count())
        .unwrap_or(0);
    let mut score = 0i64;
    let mut at = 0usize;
    let mut last: Option<usize> = None;
    for ch in &needle {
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

fn all_files(root: &Path) -> Vec<String> {
    if let Some(raw) = git(
        root,
        &[
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
        ],
        Duration::from_secs(5),
    ) {
        return String::from_utf8_lossy(&raw)
            .split('\0')
            .filter(|p| !p.is_empty())
            .take(MAX_WALK)
            .map(str::to_string)
            .collect();
    }
    let mut out = Vec::new();
    let mut stack = vec![PathBuf::new()];
    while let Some(rel) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(root.join(&rel)) else {
            continue;
        };
        for entry in entries.flatten() {
            if out.len() >= MAX_WALK {
                return out;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = rel.join(&name);
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => {
                    if !SKIP_DIRS.contains(&name.as_str()) {
                        stack.push(path);
                    }
                }
                Ok(_) => out.push(path.to_string_lossy().into_owned()),
                Err(_) => {}
            }
        }
    }
    out
}

/// "Names": fuzzy file-name search over the checkout's files.
pub fn search_names(root: &Path, query: &str) -> Value {
    let query = query.trim();
    let mut hits: Vec<(i64, String)> = all_files(root)
        .into_iter()
        .filter_map(|path| fuzzy_score(&path, query).map(|score| (score, path)))
        .collect();
    hits.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.len().cmp(&b.1.len())));
    let total = hits.len();
    hits.truncate(MAX_NAME_HITS);
    json!({
        "query": query,
        "total": total,
        "results": hits.into_iter().map(|(_, path)| json!({ "path": path })).collect::<Vec<_>>(),
    })
}

/// "Contents": literal, case-insensitive text search. ripgrep when installed,
/// else `git grep`, both capped and time-limited.
pub fn search_contents(root: &Path, query: &str) -> Value {
    let query = query.trim();
    if query.chars().count() < 2 {
        return json!({ "query": query, "results": [], "total": 0 });
    }
    let raw = rg(root, query).or_else(|| {
        git(
            root,
            &[
                "grep",
                "-n",
                "-I",
                "-i",
                "-F",
                "--untracked",
                "--max-count=5",
                "-e",
                query,
            ],
            Duration::from_secs(6),
        )
    });
    let text = raw
        .map(|r| String::from_utf8_lossy(&r).into_owned())
        .unwrap_or_default();
    let mut results = Vec::new();
    for line in text.lines() {
        if results.len() >= MAX_CONTENT_HITS {
            break;
        }
        let mut parts = line.splitn(3, ':');
        let (Some(path), Some(num), Some(rest)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let Ok(num) = num.parse::<u64>() else {
            continue;
        };
        let preview: String = rest.trim().chars().take(200).collect();
        results.push(json!({ "path": path, "line": num, "text": preview }));
    }
    json!({ "query": query, "total": results.len(), "results": results })
}

fn rg(root: &Path, query: &str) -> Option<Vec<u8>> {
    let mut child = crate::syscmd::command("rg")
        .current_dir(root)
        .args([
            "-n",
            "-i",
            "-F",
            "--no-heading",
            "--color=never",
            "--max-count=5",
            "--max-columns=300",
            "--max-filesize=2M",
            "-e",
            query,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        use std::io::Read;
        let mut buf = Vec::new();
        let mut chunk = [0u8; 16384];
        // Stop reading once there is plenty: rg then dies on a closed pipe.
        while buf.len() < 512 * 1024 {
            match stdout.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
            }
        }
        buf
    });
    let deadline = Instant::now() + Duration::from_secs(6);
    loop {
        match child.try_wait() {
            // rg exits 1 for "no match", which is still an answer.
            Ok(Some(status)) => {
                let buf = reader.join().ok()?;
                return (status.code().is_some_and(|c| c <= 1)).then_some(buf);
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(15)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return reader.join().ok();
            }
        }
    }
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
        let names = search_names(&root, "new");
        assert_eq!(names["results"][0]["path"], "new.txt");
        let found = search_contents(&root, "HELLO");
        let paths: Vec<&str> = found["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["path"].as_str().unwrap())
            .collect();
        assert!(paths.contains(&"kept.txt"), "{paths:?}");
        assert!(
            !paths.iter().any(|p| p.starts_with("secret")),
            "ignored files stay out"
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
